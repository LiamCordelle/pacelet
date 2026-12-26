var assert = require('assert');
var createDelivery = require('../src/pkjs/telemetry_delivery').createDelivery;
var createTelemetry = require('../src/pkjs/telemetry').createTelemetry;

function fixture() {
  var timers = [], requests = [];
  var f = {consent: true, requests: requests, timers: timers};
  f.delivery = createDelivery({
    enabled: true,
    canSend: function() {
      if (f.unreadable) { throw new Error('unavailable'); }
      return f.consent;
    },
    transport: function(body, permitted, finish) {
      if (f.broken) { throw new Error('offline'); }
      var req = {
        body: JSON.parse(body),
        abort: function() { this.aborted = true; finish(0); },
        onerror: function() { finish(0); },
        reply: function(status) { finish(status); }
      };
      requests.push(req);
      return req;
    },
    setTimeoutFn: function(fn, delay) {
      var timer = {fn: fn, delay: delay};
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: function(timer) {
      if (timers.indexOf(timer) >= 0) { timers.splice(timers.indexOf(timer), 1); }
    }
  });
  f.tick = function(delay) {
    assert.strictEqual(timers.length, 1);
    var timer = timers.shift();
    assert.strictEqual(timer.delay, delay || 1000);
    timer.fn();
    return requests[requests.length - 1];
  };
  f.drain = function() {
    while (timers.length) { f.tick().reply(204); }
    return requests.map(function(r) { return r.body; });
  };
  return f;
}

function run(name, fn) {
  fn(fixture());
  console.log('ok - ' + name);
}

run('both the delivery switch and separate external consent are required', function(f) {
  assert.strictEqual(createDelivery({enabled:true}), null);
  assert.strictEqual(createDelivery({enabled:false, canSend:function() { return true; }}), null);
  f.consent = false;
  f.delivery.increment('activity', 'walking');
  f.consent = true;
  assert.deepStrictEqual(f.drain(), []);
  f.delivery.increment('activity', 'running');
  f.unreadable = true;
  f.tick();
  assert.deepStrictEqual(f.drain(), []);
});

run('only allowed labels reach the transport, asynchronously and once', function(f) {
  var add = f.delivery.increment;
  add('hr', '144');
  add('distance', '5km', 'other');
  add('feature', '51.5,-0.1');
  add('feature', {route: true});
  add('pace', '4:40-4:49/km', 'cycling');
  add('strava', 'private-token');
  assert.strictEqual(f.timers.length, 0);
  add('distance', '5km', 'running');
  add('distance', '5km', 'running');
  assert.strictEqual(f.requests.length, 0);
  var first = f.tick();
  add('distance', '5km', 'running');
  assert.strictEqual(f.timers.length, 1);
  first.reply(204);
  first.onerror();
  assert.deepStrictEqual(f.drain(), [2, 1].map(function(n) {
    return {schema:2, metric:'distance', activity:'running', bins:{'5km':n}};
  }));
});

run('actual exercise increments match separate local distributions without preview backfill', function(f) {
  var store = {getUsageChoice:function() { return 2; },
    getUsageCounters:function() { return null; }, setUsageCounters:function() { return true; }};
  var usage = createTelemetry({store:store, delivery:f.delivery});
  f.consent = false;
  usage.feature('history');
  f.consent = true;
  usage.start();
  usage.finish(true, 'running', 5000, 1425, 1425, 0, 0, 0);
  assert.strictEqual(f.requests.length, 0);
  var expected = usage.snapshot().filter(function(row) { return row.metric !== 'feature'; });
  var sent = f.drain();
  sent.sort(function(a, b) { return a.metric.localeCompare(b.metric); });
  assert.deepStrictEqual(sent, expected);
  assert.ok(sent.some(function(r) { return r.metric === 'pace' && r.bins['4:40-4:49/km'] === 1; }));
  usage.outcome('strava','uploaded');
  usage.reset();
  assert.strictEqual(f.timers.length, 0);
});

run('count and bin limits split reports and the memory queue is bounded', function(f) {
  var i;
  for (i = 1; i <= 19; i++) { f.delivery.increment('distance', i+'km', 'walking'); }
  for (i = 0; i < 65; i++) { f.delivery.increment('feature', 'route'); }
  var rows = f.drain();
  assert.deepStrictEqual(rows.map(function(r) { return Object.keys(r.bins).length; }), [16,3,1,1]);
  assert.strictEqual(rows[2].bins.route, 64);
  assert.strictEqual(rows[3].bins.route, 1);
  for (i = 0; i < 6500; i++) { f.delivery.increment('activity', 'running'); }
  assert.strictEqual(f.drain().length, 4+96);
});

run('withdrawal aborts an active request and ignores stale responses', function(f) {
  f.delivery.increment('activity', 'running');
  f.delivery.increment('gps', 'locked');
  var first = f.tick();
  f.delivery.reset();
  assert.strictEqual(first.aborted, true);
  f.delivery.increment('activity', 'cycling');
  var second = f.tick();
  first.reply(429);
  second.reply(204);
  assert.strictEqual(f.timers.length, 0);
  assert.strictEqual(f.requests.length, 2);
});

run('rate limiting backs off without replaying an ambiguous response', function(f) {
  f.delivery.increment('feature', 'laps');
  f.tick().reply(429);
  f.delivery.increment('feature', 'route');
  var next = f.tick(60000);
  assert.deepStrictEqual(next.body.bins, {route: 1});
  next.reply(204);
  assert.strictEqual(f.timers.length, 0);
});

run('authentication failure clears pending work and suspends this session', function(f) {
  f.delivery.increment('feature', 'laps');
  f.delivery.increment('activity', 'walking');
  f.tick().reply(403);
  f.delivery.increment('feature', 'route');
  assert.strictEqual(f.timers.length, 0);
  assert.strictEqual(f.requests.length, 1);
});

run('offline, server errors and missing callbacks never replay uncertain writes', function(f) {
  f.delivery.increment('activity','running');
  f.broken = true;
  f.tick();
  f.broken = false;
  f.delivery.increment('activity','cycling');
  var stalled = f.tick(60000);
  f.tick(10000);
  assert.ok(stalled.aborted);
  f.delivery.increment('feature','laps');
  f.tick(60000).onerror();
  f.delivery.increment('feature','route');
  f.tick(60000).reply(503);
  f.tick(60000);
  assert.strictEqual(f.timers.length, 0);
  assert.strictEqual(f.requests.length, 3);
});
