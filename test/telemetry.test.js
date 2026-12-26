var assert = require('assert');
var Store = require('../src/pkjs/activity_store');
var Telemetry = require('../src/pkjs/telemetry');

function fixture() {
  var values = {};
  var clock = Date.UTC(2026, 0, 1);
  var storage = {
    getItem: function(k) { return values[k] || null; },
    setItem: function(k, v) { values[k] = v; },
    removeItem: function(k) { delete values[k]; }
  };
  var store = Store.createActivityStore({storage: storage});
  var options = {store: store, nowMs: function() { return clock; }};
  var f = {
    usage: Telemetry.createTelemetry(options), storage: storage, store: store,
    restart: function() { f.usage = Telemetry.createTelemetry(options); f.usage.ready(); },
    setTime: function(t) { clock = t; },
    record: function(type, metres, moving, elapsed, pauses) {
      f.usage.start();
      f.usage.finish(true, type, metres, moving, elapsed === undefined ? moving : elapsed,
        pauses || 0, 0, 0);
    },
    bins: function(metric, type) {
      var rows = (f.usage.snapshot() || []).filter(function(row) {
        return row.metric === metric && row.activity === type;
      });
      return rows.length ? rows[0].bins : {};
    }
  };
  return f;
}

function run(name, fn) {
  var f = fixture();
  f.store.setUsageChoice(2);
  fn(f);
  console.log('ok - ' + name);
}

run('previous preview opt-ins require a fresh decision and refusals stand', function(f) {
  f.storage.setItem('paceletUsageChoice', '2');
  assert.strictEqual(f.store.getUsageChoice(), 0);
  f.record('running', 5000, 1800);
  assert.strictEqual(f.store.getUsageCounters(), null);
  assert.strictEqual(f.store.answerUsageInvitation(2), 2);
  f.store.setUsageChoice(1);
  assert.strictEqual(f.store.answerUsageInvitation(2), 1);
});

run('no counts without consent and no backfill after mid-workout changes', function(f) {
  f.store.setUsageChoice(1);
  var u = f.usage;
  u.acquisition('start');
  u.feature('history');
  u.start();
  u.outcome('tcx', 'prepared');
  f.store.setUsageChoice(2);
  u.acquisition('locked');
  u.finish(true, 'running', 5000, 1800, 1800, 0, 0, 0);
  assert.deepStrictEqual(u.snapshot(), []);
  assert.strictEqual(f.store.getUsageCounters(), null);
  f.record('running', 5000, 1800);
  f.store.setUsageChoice(1);
  assert.strictEqual(f.store.getUsageCounters(), null);
  u.outcome('strava', 'uploaded');
  f.store.setUsageChoice(2);
  assert.deepStrictEqual(u.snapshot(), []);
});

run('pace has ten-second lower-inclusive bands, computed before distance rounding', function(f) {
  [269, 270, 279, 280, 285, 289, 290, 300].forEach(function(pace) {
    f.record('running', 6000, pace * 6);
  });
  f.record('running', 8400, 2394);
  f.record('walking', 2000, 1218);
  f.record('walking', 2000, 1220);
  assert.deepStrictEqual(f.bins('pace', 'running'), {
    '4:20-4:29/km': 1, '4:30-4:39/km': 2, '4:40-4:49/km': 4, '4:50-4:59/km': 1, '5:00-5:09/km': 1
  });
  assert.deepStrictEqual(f.bins('pace', 'walking'), {'10:00-10:09/km': 1, '10:10-10:19/km': 1});
  f.record('running', 0, 120);
  f.record('running', 100, 0);
  f.record('running', 1000, 179);
  f.record('running', 1000, 900);
  assert.strictEqual(f.bins('pace', 'running')['under_3:00/km'], 1);
  assert.strictEqual(f.bins('pace', 'running')['15:00/km_plus'], 1);
});

run('distance, speed, duration and pauses accumulate independent bins', function(f) {
  [749, 5000, 5499, 5500, 8000, 10000, 21000, 42000, 52500, 105000, 200000]
    .forEach(function(m) { f.record('running', m, 1500); });
  assert.deepStrictEqual(f.bins('distance', 'running'), {
    '0.75km': 1, '5km': 2, '6km': 1, '8km': 1, '10km': 1,
    '22km': 1, '42km': 1, '55km': 1, '110km': 1, '200km_plus': 1
  });
  f.record('cycling', 25100, 3600, 4500, 7);
  assert.deepStrictEqual(f.bins('speed', 'cycling'), {'25kmh': 1});
  assert.deepStrictEqual(f.bins('moving_duration', 'cycling'), {'60min': 1});
  assert.deepStrictEqual(f.bins('elapsed_duration', 'cycling'), {'75min': 1});
  assert.deepStrictEqual(f.bins('paused_percent', 'cycling'), {'20': 1});
  assert.deepStrictEqual(f.bins('pauses', 'cycling'), {'6_10': 1});
  assert.deepStrictEqual(f.bins('pace', 'cycling'), {});
  f.record('walking', 500, 90, 30000);
  assert.deepStrictEqual(f.bins('moving_duration', 'walking'), {'2min': 1});
  assert.deepStrictEqual(f.bins('elapsed_duration', 'walking'), {'480min_plus': 1});
});

run('different workout pairings produce the same independent distance and pause totals', function(f) {
  var g = fixture();
  g.store.setUsageChoice(2);
  f.record('running', 5000, 1500, 1800, 1);
  f.record('running', 8000, 2400, 2600, 3);
  g.record('running', 5000, 1500, 1800, 3);
  g.record('running', 8000, 2400, 2600, 1);
  assert.deepStrictEqual(f.usage.snapshot(), g.usage.snapshot());
});

run('UTC week and month close once across restarts and preserve streaks', function(f) {
  f.record('running', 6123, 1800);
  f.record('running', 4500, 1750);
  f.setTime(Date.UTC(2026, 0, 4));
  f.record('cycling', 33100, 3600);
  f.setTime(Date.UTC(2026, 0, 5)); // Monday
  f.restart();
  f.usage.ready();
  assert.deepStrictEqual(f.bins('weekly_activities'), {'3': 1});
  assert.deepStrictEqual(f.bins('weekly_days'), {'2': 1});
  assert.deepStrictEqual(f.bins('weekly_minutes'), {'120': 1});
  assert.deepStrictEqual(f.bins('weekly_km', 'running'), {'10': 1});
  assert.deepStrictEqual(f.bins('weekly_km', 'cycling'), {'35': 1});
  f.record('walking', 1100, 900);
  assert.deepStrictEqual(f.bins('consecutive_weeks'), {'2': 1});
  f.setTime(Date.UTC(2026, 1, 1));
  f.record('running', 6000, 1800);
  assert.deepStrictEqual(f.bins('monthly_sports'), {walking_running_cycling: 1});
  assert.deepStrictEqual(f.bins('primary_sport'), {running: 1});
  assert.deepStrictEqual(f.bins('monthly_days'), {'3': 1});
  assert.deepStrictEqual(f.bins('monthly_activities'), {'4': 1});
  assert.deepStrictEqual(f.bins('consecutive_months'), {'2': 1});
  assert.deepStrictEqual(f.bins('return_days'), {'1': 1, '15_30': 1});
  assert.deepStrictEqual(f.bins('weekly_active'), {active: 2});
  assert.deepStrictEqual(f.bins('monthly_active'), {active: 1});
  f.setTime(Date.UTC(2026, 3, 7));
  f.record('walking', 1000, 900);
  assert.strictEqual(f.bins('consecutive_months')['1'], 1);
  assert.strictEqual(f.bins('return_days')['31_plus'], 1);
});

run('milestones are counted once and activity counts are capped', function(f) {
  for (var i = 0; i < 106; i++) { f.record('walking', 5000, 3600); }
  assert.deepStrictEqual(f.bins('first_sport'), {walking: 1});
  assert.deepStrictEqual(f.bins('monthly_milestone'), {'5': 1, '10': 1, '20': 1});
  assert.deepStrictEqual(f.bins('lifetime_milestone'),
    {'1': 1, '2': 1, '5': 1, '10': 1, '25': 1, '50': 1, '100': 1});
  f.setTime(Date.UTC(2026, 1, 1));
  f.usage.ready();
  assert.deepStrictEqual(f.bins('activities_per_day'), {'4_plus': 1});
  assert.deepStrictEqual(f.bins('weekly_activities'), {'15_plus': 1});
  assert.deepStrictEqual(f.bins('monthly_activities'), {'31_plus': 1});
});

run('only whitelisted counters survive, with no IDs, times, location or health fields', function(f) {
  var u = f.usage;
  u.outcome('strava', 'token-123');
  u.outcome('toString', 'unexpected');
  u.start();
  u.finish(true, 'pt-user', 1200, 50, 50, 1, 0, 0);
  f.record('running', NaN, 10);
  f.record('walking', 2, -1);
  u.feature('zones');
  u.feature('heart');
  u.settings(1, true, false, false, 'private device name');
  u.start();
  u.signals(1 | 2 | 4 | 8 | 32 | 512);
  u.feature('route');
  u.feature('route');
  u.finish(true, 'running', 5321, 1678, 1728, 1, 2, 1);
  assert.deepStrictEqual(f.bins('feature'), {laps: 1, history_detail: 1, button_guide: 1, route: 1});
  assert.deepStrictEqual(f.bins('laps_view'), {'5_15s': 1});
  assert.deepStrictEqual(f.bins('route_view'), {'15s_plus': 1});
  assert.deepStrictEqual(f.bins('connection'), {reconnected: 1});
  assert.deepStrictEqual(f.bins('gps_gaps'), {multiple: 1});
  assert.deepStrictEqual(f.bins('gps_recoveries'), {one: 1});
  assert.deepStrictEqual(f.bins('motion'), {key_moments: 1});
  u.snapshot().forEach(function(row) {
    assert.strictEqual(row.schema, 2);
    assert.deepStrictEqual(Object.keys(row).sort(), row.activity ?
      ['activity', 'bins', 'metric', 'schema'] : ['bins', 'metric', 'schema']);
  });
  var data = JSON.stringify([u.snapshot(), f.store.getUsageCounters()]);
  assert.ok(!/5321|1678|1728|token|private device|pt-user|heart|zones|coordinates|latitude|timestamp/i.test(data));
});

run('GPS timing, save failures, and repeated finish callbacks are bounded', function(f) {
  var u = f.usage;
  var clock = 0;
  [0, 4999, 5000, 15000, 30000, 60000].forEach(function(ms) {
    f.setTime(clock);
    u.acquisition('start');
    clock += ms;
    f.setTime(clock);
    u.acquisition('locked');
  });
  assert.deepStrictEqual(f.bins('gps_lock'),
    {under_5s: 2, '5_15s': 1, '15_30s': 1, '30_60s': 1, '60s_plus': 1});
  u.acquisition('start');
  u.acquisition('failed');
  u.acquisition('locked');
  assert.deepStrictEqual(f.bins('gps'), {failed: 1, locked: 6});
  u.start();
  u.finish(false);
  assert.strictEqual(f.store.getUsageCounters(), null);
  u.finish(true, 'walking', 2000, 1200, 1250, 2, 0, 0);
  u.finish(true, 'walking', 2000, 1200, 1250, 2, 0, 0);
  assert.deepStrictEqual(f.bins('save'), {failed: 1, saved: 1});
});

run('storage failures skip engagement without pruning history or blocking saves', function(f) {
  var writes = 0;
  f.storage.setItem = function() { writes++; throw new Error('quota'); };
  f.record('running', 2000, 800);
  assert.strictEqual(writes, 1);
  assert.deepStrictEqual(f.bins('weekly_active'), {});
  assert.deepStrictEqual(f.bins('activity'), {running: 1});
});
