var assert = require('assert');
var ActivityStore = require('../src/pkjs/activity_store');

function run(name, fn) {
  var originalNow = Date.now;
  var originalTimeout = global.setTimeout;
  try {
    fn();
  } finally {
    Date.now = originalNow;
    global.setTimeout = originalTimeout;
  }
  console.log('ok - ' + name);
}

function createMemoryStorage() {
  var values = {};
  return {
    getItem: function(key) {
      return values.hasOwnProperty(key) ? values[key] : null;
    },
    setItem: function(key, value) {
      values[key] = String(value);
    },
    removeItem: function(key) {
      delete values[key];
    }
  };
}

function latestMessageWith(messages, key, value) {
  var i;
  for (i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].hasOwnProperty(key) &&
        (typeof value === 'undefined' || messages[i][key] === value)) {
      return messages[i];
    }
  }
  return null;
}

function launchRuntime(storage, options) {
  options = options || {};
  var listeners = {};
  var messages = [];
  var timers = [];
  var failures = options.sendFailures || 0;
  var position = {
    coords: {
      latitude: 51.5074,
      longitude: -0.1278,
      accuracy: 8,
      altitude: 20
    },
    timestamp: Date.now()
  };

  global.localStorage = storage;
  var mockNavigator = {
    geolocation: {
      watchPosition: function(success) {
        this.watchSuccess = success;
        return 11;
      },
      clearWatch: function() {},
      getCurrentPosition: function(success) {
        if (options.manualGps) {
          this.pollSuccess = success;
          return;
        }
        position.timestamp = Date.now();
        success(position);
      }
    }
  };
  // Node 24 exposes navigator through a getter.
  Object.defineProperty(global, 'navigator', { configurable: true, value: mockNavigator });
  global.XMLHttpRequest = options.XMLHttpRequest || function() {};
  global.setInterval = function() { return 12; };
  global.clearInterval = function() {};
  if (options.sendFailures) {
    global.setTimeout = function(fn) { timers.push(fn); };
  }
  global.Pebble = {
    addEventListener: function(name, callback) {
      listeners[name] = callback;
    },
    sendAppMessage: function(dictionary, success, failure) {
      messages.push(dictionary);
      if (failures > 0) { failures -= 1; failure(); return; }
      if (success) {
        success();
      }
    },
    openURL: function(url) { options.url = url; }
  };

  delete require.cache[require.resolve('../src/pkjs/index')];
  var telemetry = require('../src/pkjs/telemetry');
  var create = telemetry.createTelemetry;
  var usage;
  var scope = require('../src/pkjs/usage_scope');
  var queue = require('../src/pkjs/telemetry_delivery');
  var createBatch = queue.createBatchDelivery;
  var originalScope = scope.sharing;
  try {
    scope.sharing = options.sharing === true;
    if (options.testSender) {
      queue.createBatchDelivery = function(config) {
        assert.strictEqual(config.enabled, false);
        return createBatch(Object.assign({}, config, options.testSender, {enabled:true}));
      };
    }
    telemetry.createTelemetry = function(config) {
      usage = create(config);
      return usage;
    };
    require('../src/pkjs/index');
  } finally {
    scope.sharing = originalScope;
    queue.createBatchDelivery = createBatch;
    telemetry.createTelemetry = create;
  }

  return {
    messages: messages,
    reports: function() { return usage.snapshot() || []; },
    bins: function(metric) {
      var row = (usage.snapshot() || []).filter(function(r) { return r.metric === metric; })[0];
      return row ? row.bins : {};
    },
    config: function() {
      listeners.showConfiguration();
      return decodeURIComponent(options.url);
    },
    save: function(payload) {
      listeners.webviewclosed({ response: encodeURIComponent(JSON.stringify(payload)) });
    },
    retryNext: function() { timers.shift()(); },
    fix: function(timestamp, source) {
      // Match the phone bridge, whose successful callbacks contain only coords.
      var fix = { coords: position.coords };
      if (typeof timestamp !== 'undefined') { fix.timestamp = timestamp; }
      global.navigator.geolocation[source === 'poll' ?
        'pollSuccess' : 'watchSuccess'](fix);
    },
    ready: function() {
      listeners.ready();
    },
    send: function(payload) {
      listeners.appmessage({ payload: payload });
    }
  };
}

['watch', 'poll'].forEach(function(source) {
  run('runtime starts from a timestamp-less phone ' + source + ' fix', function() {
    var clock = 1800000000000;
    Date.now = function() { return clock; };
    var storage = createMemoryStorage();
    var runtime = launchRuntime(storage, { manualGps: true });
    runtime.ready();
    runtime.send({ REQUEST_GPS: 1 });
    assert.strictEqual(latestMessageWith(runtime.messages, 'GPS_STATUS').GPS_STATUS, 1);
    clock += 100;
    runtime.fix(undefined, source);
    // A quick lock must reach the watch without waiting for another callback.
    assert.strictEqual(latestMessageWith(runtime.messages, 'GPS_STATUS').GPS_STATUS, 2);
    clock += 3000; // Watch countdown.
    runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });
    assert.ok(latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1));
    assert.ok(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY));
  });
});

run('runtime refuses to start when a timestamp-less fix has aged out', function() {
  var clock = 1800000000000;
  Date.now = function() { return clock; };
  var storage = createMemoryStorage();
  var runtime = launchRuntime(storage, { manualGps: true });
  runtime.ready();
  runtime.send({ REQUEST_GPS: 1 });
  runtime.fix();
  assert.strictEqual(latestMessageWith(runtime.messages, 'GPS_STATUS').GPS_STATUS, 2);
  clock += 16000;
  runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });
  assert.strictEqual(latestMessageWith(runtime.messages, 'GPS_STATUS').GPS_STATUS, 1);
  assert.strictEqual(latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1), null);
  assert.strictEqual(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY), null);
  assert.strictEqual(runtime.messages[runtime.messages.length - 1].RECOVERY_MESSAGE, 'GPS LOST');
  assert.strictEqual(runtime.messages[runtime.messages.length - 1].ACTIVITY_STATE, 0);
});

run('runtime restores, resumes, and idempotently finishes a draft', function() {
  var storage = createMemoryStorage();
  var first = launchRuntime(storage);
  first.ready();
  first.send({ REQUEST_GPS: 1 });
  first.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });

  var active = latestMessageWith(first.messages, 'ACTIVITY_STATE', 1);
  assert.ok(active);
  assert.ok(active.ACTIVITY_ID.indexOf('pt-') === 0);
  assert.ok(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY));

  var restarted = launchRuntime(storage);
  restarted.ready();
  var recoverable = latestMessageWith(
    restarted.messages, 'ACTIVITY_STATE', 3);
  assert.ok(recoverable);
  assert.strictEqual(recoverable.AUTO_RESUME, 1);
  assert.strictEqual(recoverable.ACTIVITY_ID, active.ACTIVITY_ID);

  restarted.send({
    RECOVER_ACTIVITY: 1,
    ACTIVITY_ID: active.ACTIVITY_ID
  });
  assert.ok(latestMessageWith(restarted.messages, 'ACTIVITY_STATE', 1));

  restarted.send({ PAUSE_ACTIVITY: 1, ACTIVITY_ID: 'wrong-id' });
  assert.strictEqual(
    restarted.messages[restarted.messages.length - 1].ACTIVITY_STATE,
    1
  );
  assert.strictEqual(
    restarted.messages[restarted.messages.length - 1].RECOVERY_MESSAGE,
    'SESSION CHANGED'
  );
  restarted.send({
    PAUSE_ACTIVITY: 1,
    ACTIVITY_ID: active.ACTIVITY_ID
  });
  assert.strictEqual(
    restarted.messages[restarted.messages.length - 1].ACTIVITY_STATE,
    2
  );
  restarted.send({ RESUME_ACTIVITY: 1, ACTIVITY_ID: 'wrong-id' });
  assert.strictEqual(
    restarted.messages[restarted.messages.length - 1].ACTIVITY_STATE,
    2
  );
  assert.strictEqual(
    restarted.messages[restarted.messages.length - 1].RECOVERY_MESSAGE,
    'SESSION CHANGED'
  );
  restarted.send({
    RESUME_ACTIVITY: 1,
    ACTIVITY_ID: active.ACTIVITY_ID
  });
  assert.strictEqual(
    restarted.messages[restarted.messages.length - 1].ACTIVITY_STATE,
    1
  );

  restarted.send({
    FINISH_ACTIVITY: 1,
    ACTIVITY_ID: active.ACTIVITY_ID
  });
  assert.ok(latestMessageWith(restarted.messages, 'ACTIVITY_STATE', 0));
  assert.strictEqual(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY), null);
  assert.strictEqual(
    JSON.parse(storage.getItem(ActivityStore.ACTIVITIES_KEY)).length,
    1
  );

  restarted.send({
    FINISH_ACTIVITY: 1,
    ACTIVITY_ID: active.ACTIVITY_ID
  });
  assert.strictEqual(
    JSON.parse(storage.getItem(ActivityStore.ACTIVITIES_KEY)).length,
    1
  );
});

run('runtime discards only the matching recovered draft', function() {
  var storage = createMemoryStorage();
  var first = launchRuntime(storage);
  first.ready();
  first.send({ REQUEST_GPS: 1 });
  first.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 2 });
  var active = latestMessageWith(first.messages, 'ACTIVITY_STATE', 1);

  var restarted = launchRuntime(storage);
  restarted.ready();
  restarted.send({ DISCARD_ACTIVITY: 1, ACTIVITY_ID: 'wrong-id' });
  assert.ok(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY));

  restarted.send({
    DISCARD_ACTIVITY: 1,
    ACTIVITY_ID: active.ACTIVITY_ID
  });
  assert.strictEqual(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY), null);
  assert.ok(latestMessageWith(restarted.messages, 'ACTIVITY_STATE', 0));
});

run('runtime retries failed state sends in order before newer upload state',function(){
  var runtime=launchRuntime(createMemoryStorage(),{sendFailures:2});
  runtime.ready();assert.strictEqual(runtime.messages.length,1);
  runtime.retryNext();assert.strictEqual(runtime.messages.length,2);
  runtime.retryNext();assert.strictEqual(runtime.messages.length,4);
  assert.deepStrictEqual(runtime.messages[0],runtime.messages[2]);
  assert.strictEqual(runtime.messages[3].UPLOAD_PENDING,0);
});

run('runtime echoes pause snapshots, makes target states idempotent, and protects session IDs',function(){
  var clock=1800000000000;Date.now=function(){return clock;};
  var runtime=launchRuntime(createMemoryStorage());runtime.ready();
  runtime.send({USAGE_CHOICE:2});
  runtime.send({REQUEST_GPS:1});runtime.send({START_ACTIVITY:1,ACTIVITY_TYPE:1});
  var started=latestMessageWith(runtime.messages,'ACTIVITY_STATE',1);
  clock+=15000;
  function packet(start,end){var bytes=[];[start,end].forEach(function(stamp){for(var i=0;i<6;i++){bytes.push(stamp%256);stamp=Math.floor(stamp/256);}});return bytes;}
  var paused=packet(clock-10000,0);
  runtime.send({PAUSE_ACTIVITY:1,ACTIVITY_ID:started.ACTIVITY_ID,PAUSE_WINDOWS:paused});
  var reply=runtime.messages[runtime.messages.length-1];
  assert.strictEqual(reply.ACTIVITY_STATE,2);assert.strictEqual(reply.ACTIVITY_MOVING_S,5);assert.deepStrictEqual(reply.PAUSE_WINDOWS,paused);
  var resumed=packet(clock-10000,clock-5000);
  runtime.send({RESUME_ACTIVITY:1,ACTIVITY_ID:started.ACTIVITY_ID,PAUSE_WINDOWS:resumed});
  runtime.send({RESUME_ACTIVITY:1,ACTIVITY_ID:started.ACTIVITY_ID,PAUSE_WINDOWS:resumed});
  reply=runtime.messages[runtime.messages.length-1];assert.strictEqual(reply.ACTIVITY_STATE,1);assert.strictEqual(reply.ACTIVITY_MOVING_S,10);
  runtime.send({RESUME_ACTIVITY:1,ACTIVITY_ID:started.ACTIVITY_ID,PAUSE_WINDOWS:[1,2,3]});
  assert.strictEqual(runtime.messages[runtime.messages.length-1].RECOVERY_MESSAGE,'PAUSE SYNC FAILED');
  assert.strictEqual(runtime.messages[runtime.messages.length-1].PAUSE_WINDOWS,undefined);
  runtime.send({PAUSE_ACTIVITY:1,ACTIVITY_ID:'wrong',PAUSE_WINDOWS:paused});
  assert.strictEqual(runtime.messages[runtime.messages.length-1].RECOVERY_MESSAGE,'SESSION CHANGED');
  var terminal = packet(clock, 0);
  clock += 45000;
  runtime.send({FINISH_ACTIVITY:1,ACTIVITY_ID:started.ACTIVITY_ID,PAUSE_WINDOWS:terminal});
  assert.deepStrictEqual(runtime.bins('pauses'), {'1': 1});
  assert.deepStrictEqual(runtime.bins('paused_percent'), {'35': 1});
});

run('a new GPS search rejects cached fixes and stale callbacks', function() {
  var clock = 1800000000000;
  Date.now = function() { return clock; };
  var runtime = launchRuntime(createMemoryStorage(), { manualGps: true });
  runtime.ready();
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 10 });
  runtime.fix();
  var oldCallback = global.navigator.geolocation.watchSuccess;
  assert.strictEqual(latestMessageWith(runtime.messages, 'GPS_STATUS').GPS_STATUS, 2);
  clock += 1000;
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 11 });
  oldCallback({coords: { latitude: 51, longitude: 0, accuracy: 8 }});
  runtime.fix(clock - 500);
  var searching = latestMessageWith(runtime.messages, 'GPS_STATUS');
  assert.strictEqual(searching.GPS_REQUEST_ID, 11);
  assert.strictEqual(searching.GPS_STATUS, 1);
  assert.strictEqual(searching.GPS_ACCURACY, -1);
  runtime.fix();
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 11 });
  assert.strictEqual(latestMessageWith(runtime.messages, 'GPS_STATUS').GPS_STATUS, 2);
});

run('only the current recording can request a bounded route', function() {
  var runtime = launchRuntime(createMemoryStorage());
  runtime.ready();
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 10 });
  runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });
  var id = latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1).ACTIVITY_ID;
  runtime.send({ REQUEST_ROUTE: 1, ACTIVITY_ID: 'old' });
  assert.strictEqual(latestMessageWith(runtime.messages, 'ROUTE_POINTS'), null);
  runtime.send({ REQUEST_ROUTE: 1, ACTIVITY_ID: id });
  var reply = latestMessageWith(runtime.messages, 'ROUTE_POINTS');
  assert.strictEqual(reply.ACTIVITY_ID, id);
  assert.deepStrictEqual(reply.ROUTE_POINTS, [1, 75, 190]);
});

run('finish acknowledges a saved activity with its current Strava state in one message', function() {
  var storage = createMemoryStorage();
  var requests = [];
  var poll;
  global.setTimeout = function(fn) { poll = fn; };
  storage.setItem(ActivityStore.SETTINGS_KEY, JSON.stringify({
    stravaEnabled: true, stravaAutoUpload: true,
    stravaClientId: '42', stravaClientSecret: 'test',
    stravaRefreshToken: 'test-refresh', stravaAccessToken: 'test-access',
    stravaExpiresAt: 9999999999, stravaScope: 'activity:write'
  }));
  function PendingRequest() {}
  PendingRequest.prototype.open = function(method) { this.method = method; };
  PendingRequest.prototype.setRequestHeader = function() {};
  PendingRequest.prototype.send = function() {
    if (this.method === 'POST') {
      assert.strictEqual(JSON.parse(storage.getItem(ActivityStore.ACTIVITIES_KEY))[0]
        .stravaStatus, 'uploading');
    }
    requests.push(this);
  };
  var runtime = launchRuntime(storage, { XMLHttpRequest: PendingRequest });
  runtime.send({ USAGE_CHOICE: 2 });
  runtime.ready();
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 1 });
  runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });
  var id = latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1).ACTIVITY_ID;
  var start = runtime.messages.length;
  runtime.send({ FINISH_ACTIVITY: 1, ACTIVITY_ID: id });
  var finish = runtime.messages.slice(start).filter(function(message) {
    return message.ACTIVITY_ID === id && message.STRAVA_STATUS !== undefined;
  });
  assert.strictEqual(finish.length, 1);
  assert.strictEqual(finish[0].ACTIVITY_STATE, 0);
  assert.strictEqual(finish[0].SUMMARY_POINTS, 1);
  assert.strictEqual(finish[0].STRAVA_STATUS, 2);
  assert.strictEqual(finish[0].UPLOAD_PENDING, 1);
  assert.strictEqual(requests.length, 1);

  // A lost acknowledgement can be retried without posting a second upload.
  runtime.send({ FINISH_ACTIVITY: 1, ACTIVITY_ID: id });
  var retry = latestMessageWith(runtime.messages, 'SUMMARY_POINTS');
  assert.deepStrictEqual(retry, finish[0]);
  assert.strictEqual(requests.length, 1);

  requests[0].status = 201;
  requests[0].responseText = JSON.stringify({id: 42});
  requests[0].onload();
  assert.strictEqual(latestMessageWith(runtime.messages, 'STRAVA_STATUS', 3)
    .UPLOAD_PENDING, 1);
  assert.strictEqual(typeof poll, 'function');
  poll();
  assert.strictEqual(requests[1].method, 'GET');
  requests[1].status = 200;
  requests[1].responseText = JSON.stringify({activity_id: 123});
  requests[1].onload();
  assert.deepStrictEqual(runtime.bins('strava'), {uploading: 1, uploaded: 1});
  assert.deepStrictEqual(runtime.bins('activity'), {running: 1});
  assert.strictEqual(latestMessageWith(runtime.messages, 'STRAVA_STATUS', 4)
    .UPLOAD_PENDING, 0);
});

run('an offline Strava upload reports failure and keeps the saved activity', function() {
  var storage = createMemoryStorage();
  storage.setItem(ActivityStore.SETTINGS_KEY, JSON.stringify({
    stravaEnabled: true, stravaAutoUpload: true,
    stravaClientId: '42', stravaClientSecret: 'test',
    stravaRefreshToken: 'test-refresh', stravaAccessToken: 'test-access',
    stravaExpiresAt: 9999999999, stravaScope: 'activity:write'
  }));
  function OfflineRequest() {}
  OfflineRequest.prototype.open = function() {};
  OfflineRequest.prototype.setRequestHeader = function() {};
  OfflineRequest.prototype.send = function() { this.onerror(); };
  var runtime = launchRuntime(storage, { XMLHttpRequest: OfflineRequest });
  runtime.ready();
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 1 });
  runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });
  var id = latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1).ACTIVITY_ID;
  runtime.send({ FINISH_ACTIVITY: 1, ACTIVITY_ID: id });
  var failure = latestMessageWith(runtime.messages, 'STRAVA_STATUS', 5);
  assert.strictEqual(failure.ACTIVITY_ID, id);
  assert.strictEqual(failure.SUMMARY_POINTS, 1);
  assert.strictEqual(failure.UPLOAD_PENDING, 0);
  var saved = JSON.parse(storage.getItem(ActivityStore.ACTIVITIES_KEY))[0];
  assert.strictEqual(saved.id, id);
  assert.strictEqual(saved.stravaStatus, 'failed');
  assert.strictEqual(saved.stravaError, 'Network error');
  var history = latestMessageWith(runtime.messages, 'HISTORY_ITEMS');
  assert.strictEqual(history.HISTORY_ITEMS.split(',').pop(), '5');
});

run('usage invitations persist once and delayed watch replies respect phone edits', function() {
  var storage = createMemoryStorage();
  var runtime = launchRuntime(storage);
  var settings = JSON.stringify({motionMode: 2, stravaRefreshToken: 'test'});
  storage.setItem(ActivityStore.SETTINGS_KEY, settings);
  runtime.ready();
  assert.strictEqual(runtime.messages[0].USAGE_CHOICE, 0);
  runtime.send({USAGE_CHOICE: '2'});
  assert.strictEqual(runtime.messages.length, 2);
  runtime.send({USAGE_CHOICE: 2});
  assert.deepStrictEqual(runtime.messages.pop(), {USAGE_CHOICE: 2});
  assert.strictEqual(storage.getItem(ActivityStore.SETTINGS_KEY), settings);
  runtime = launchRuntime(storage);
  assert.ok(runtime.config().includes('value="2" selected>On'));
  runtime.save({usageChoice: 1});
  assert.strictEqual(runtime.messages.pop().USAGE_CHOICE, 1);
  runtime.send({USAGE_CHOICE: 2});
  assert.deepStrictEqual(runtime.messages.pop(), {USAGE_CHOICE: 1});
  runtime.save({motionMode: 1});
  assert.strictEqual(runtime.messages.pop().USAGE_CHOICE, 1);
  runtime = launchRuntime(storage);
  runtime.send({REQUEST_SETTINGS: 1, REQUEST_ACTIVITY_STATE: 1});
  assert.strictEqual(runtime.messages[0].USAGE_CHOICE, 1);
  runtime.save({usageChoice: 2});
  runtime.send({USAGE_CHOICE: 1});
  assert.deepStrictEqual(runtime.messages.pop(), {USAGE_CHOICE: 2});
});

run('usage opt-in is not acknowledged when phone storage fails', function() {
  var storage = createMemoryStorage();
  var runtime = launchRuntime(storage);
  storage.setItem = function() { throw new Error('quota'); };
  runtime.send({USAGE_CHOICE: 2});
  assert.deepStrictEqual(runtime.messages.pop(), {USAGE_CHOICE: 0});
  assert.ok(runtime.config().includes('Ask me on my watch'));
});

run('unreadable phone preferences cannot be overwritten by a watch retry', function() {
  var storage = createMemoryStorage();
  var runtime = launchRuntime(storage);
  runtime.save({usageChoice: 1});
  var get = storage.getItem;
  storage.getItem = function() { throw new Error('read failed'); };
  runtime.send({USAGE_CHOICE: 2});
  storage.getItem = get;
  runtime.send({REQUEST_SETTINGS: 1});
  assert.strictEqual(runtime.messages.pop().USAGE_CHOICE, 1);
});

run('local telemetry uses the current search, counts a workout once and makes no network calls', function() {
  var storage = createMemoryStorage();
  var requests = 0;
  var runtime = launchRuntime(storage, {
    manualGps: true, XMLHttpRequest: function() { requests++; }
  });
  runtime.ready();
  runtime.send({ REQUEST_HISTORY: 1 });
  assert.deepStrictEqual(runtime.reports(), []);
  runtime.send({ USAGE_CHOICE: 2 });
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 41 });
  runtime.send({ CANCEL_GPS_SEARCH: 1, GPS_REQUEST_ID: 41 });
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 42 });
  runtime.send({ CANCEL_GPS_SEARCH: 1, GPS_REQUEST_ID: 41 });
  runtime.fix();
  runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 2 });
  var id = latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1).ACTIVITY_ID;
  runtime.send({ REQUEST_ROUTE: 1, ACTIVITY_ID: id });
  runtime.send({ HR_BPM: 144 });
  runtime.send({ PAUSE_ACTIVITY: 1, ACTIVITY_ID: id });
  runtime.send({ FINISH_ACTIVITY: 1, ACTIVITY_ID: id });
  runtime.send({ FINISH_ACTIVITY: 1, ACTIVITY_ID: id });
  runtime.send({ REQUEST_HISTORY: 1 });
  runtime.send({ REQUEST_HISTORY: 1 });
  runtime.send({ EXPORT_HISTORY_TCX: 1, HISTORY_SELECTED_INDEX: 0 });
  assert.deepStrictEqual(runtime.bins('gps'), {cancelled: 1, locked: 1});
  assert.deepStrictEqual(runtime.bins('activity'), {cycling: 1});
  assert.deepStrictEqual(runtime.bins('feature'), {history: 1, route: 1});
  assert.deepStrictEqual(runtime.bins('tcx'), {prepared: 1});
  assert.deepStrictEqual(runtime.bins('pauses'), {'0': 1});
  assert.strictEqual(JSON.stringify(runtime.reports()).indexOf(id), -1);
  assert.strictEqual(requests, 0);
  runtime.save({ usageChoice: 1 });
  assert.strictEqual(ActivityStore.createActivityStore({storage:storage}).getUsageCounters(), null);
});

run('switching off and back on cannot backfill the current activity', function() {
  var runtime = launchRuntime(createMemoryStorage(), {});
  runtime.send({ USAGE_CHOICE: 2 });
  runtime.send({ REQUEST_GPS: 1, GPS_REQUEST_ID: 1 });
  runtime.send({ START_ACTIVITY: 1, ACTIVITY_TYPE: 1 });
  runtime.save({usageChoice: 1});
  runtime.save({usageChoice: 2});
  runtime.send({ FINISH_ACTIVITY: 1 });
  assert.deepStrictEqual(runtime.reports(), []);
});

run('recovery reports the new action without rebuilding statistics from a saved draft', function() {
  ['resumed', 'saved', 'discarded'].forEach(function(action) {
    var storage = createMemoryStorage();
    var first = launchRuntime(storage);
    first.send({REQUEST_GPS: 1, GPS_REQUEST_ID: 5});
    first.send({START_ACTIVITY: 1, ACTIVITY_TYPE: 0});
    var id = latestMessageWith(first.messages, 'ACTIVITY_STATE', 1).ACTIVITY_ID;
    var runtime = launchRuntime(storage);
    runtime.ready();
    runtime.save({usageChoice: 2});
    if (action === 'resumed') { runtime.send({RECOVER_ACTIVITY: 1, ACTIVITY_ID: id}); }
    if (action === 'discarded') {
      runtime.send({DISCARD_ACTIVITY: 1, ACTIVITY_ID: id});
    } else {
      runtime.send({FINISH_ACTIVITY: 1, ACTIVITY_ID: id});
    }
    assert.strictEqual(runtime.bins('recovery')[action], 1);
    assert.deepStrictEqual(runtime.bins('activity'), {});
    assert.strictEqual(ActivityStore.createActivityStore({storage: storage}).getUsageCounters(), null);
  });
});

function saveTestWorkout(runtime, type) {
  runtime.send({REQUEST_GPS:1, GPS_REQUEST_ID:1});
  runtime.send({START_ACTIVITY:1, ACTIVITY_TYPE:type});
  var id = latestMessageWith(runtime.messages, 'ACTIVITY_STATE', 1).ACTIVITY_ID;
  runtime.send({FINISH_ACTIVITY:1, ACTIVITY_ID:id});
}

run('sharing requires a new watch or phone decision and never imports the preview calendar', function() {
  var storage = createMemoryStorage();
  var preview = ActivityStore.createActivityStore({storage:storage});
  var sharing = ActivityStore.createActivityStore({storage:storage, sharing:true});
  preview.setUsageChoice(2);
  preview.setUsageCounters({schema:2, lifetime:49, today:3});
  var requests = 0;
  var runtime = launchRuntime(storage, {sharing:true, XMLHttpRequest:function(){requests++;}});
  runtime.ready();
  assert.strictEqual(runtime.messages[0].SHARING_CHOICE, 0);
  assert.strictEqual(runtime.messages[0].USAGE_CHOICE, undefined);
  runtime.send({USAGE_CHOICE:2});
  runtime.save({usageChoice:2});
  saveTestWorkout(runtime, 0);
  assert.deepStrictEqual(runtime.reports(), []);
  assert.strictEqual(sharing.getUsageCounters(), null);
  runtime.send({SHARING_CHOICE:2});
  assert.deepStrictEqual(runtime.messages.pop(), {SHARING_CHOICE:2});
  assert.strictEqual(preview.getUsageChoice(), 0);
  assert.strictEqual(preview.getUsageCounters(), null);
  runtime.send({USAGE_SIGNALS:8});
  assert.deepStrictEqual(runtime.reports(), []);
  runtime.send({SHARING_SIGNALS:8});
  assert.deepStrictEqual(runtime.bins('connection'), {reconnected:1});
  saveTestWorkout(runtime, 1);
  assert.deepStrictEqual(runtime.bins('first_sport'), {running:1});
  assert.strictEqual(sharing.getUsageCounters().lifetime, 1);
  runtime = launchRuntime(storage, {sharing:true, XMLHttpRequest:function(){requests++;}});
  runtime.ready();
  assert.strictEqual(runtime.messages[0].SHARING_CHOICE, 2);
  saveTestWorkout(runtime, 2);
  assert.strictEqual(sharing.getUsageCounters().lifetime, 2);
  assert.deepStrictEqual(runtime.bins('weekly_active'), {});
  assert.strictEqual(requests, 0);
  var history = storage.getItem(ActivityStore.ACTIVITIES_KEY);
  assert.ok(history);
  runtime.save({sharingChoice:1});
  assert.strictEqual(storage.getItem(ActivityStore.ACTIVITIES_KEY), history);
  assert.strictEqual(sharing.getUsageCounters(), null);
  assert.deepStrictEqual(runtime.reports(), []);
  runtime.send({SHARING_CHOICE:2});
  assert.deepStrictEqual(runtime.messages.pop(), {SHARING_CHOICE:1});
  runtime.save({sharingChoice:2});
  assert.strictEqual(sharing.getUsageCounters(), null);
});

run('sharing honours preview refusals, storage failure and withdrawal mid-workout', function() {
  var storage = createMemoryStorage();
  ActivityStore.createActivityStore({storage:storage}).setUsageChoice(1);
  var runtime = launchRuntime(storage,{sharing:true});
  runtime.send({SHARING_CHOICE:2});
  assert.deepStrictEqual(runtime.messages.pop(), {SHARING_CHOICE:1});
  runtime.send({REQUEST_GPS:1, GPS_REQUEST_ID:1});
  runtime.send({START_ACTIVITY:1, ACTIVITY_TYPE:0});
  runtime.save({sharingChoice:2});
  runtime.send({FINISH_ACTIVITY:1});
  assert.deepStrictEqual(runtime.bins('activity'), {});
  runtime.send({REQUEST_GPS:1, GPS_REQUEST_ID:2});
  runtime.send({START_ACTIVITY:1, ACTIVITY_TYPE:1});
  runtime.save({sharingChoice:1});
  runtime.save({sharingChoice:2});
  runtime.send({FINISH_ACTIVITY:1});
  assert.deepStrictEqual(runtime.bins('activity'), {});
  storage.setItem = storage.removeItem = function() { throw Error('unavailable'); };
  runtime.save({sharingChoice:1});
  runtime.send({REQUEST_HISTORY:1});
  assert.deepStrictEqual(runtime.reports(), []);
  runtime.send({REQUEST_SETTINGS:1});
  assert.strictEqual(runtime.messages.pop().SHARING_CHOICE, 1);
});

run('sharing queues only after a save and Off cancels queued and in-flight batches', function() {
  var storage = createMemoryStorage(), timers = new Map(), sent = [], aborted = 0;
  var sender = {
    setTimeoutFn:function(fn,ms){timers.set(fn,ms);return fn;},
    clearTimeoutFn:function(fn){timers.delete(fn);},
    transport:function(body,permitted,done){
      sent.push({body:JSON.parse(body),permitted:permitted,done:done});
      return {abort:function(){aborted++;}};
    }
  };
  function tick(){
    var fn=timers.keys().next().value;
    assert.strictEqual(timers.get(fn),0);
    timers.delete(fn);
    fn();
  }
  var runtime = launchRuntime(storage,{sharing:true,testSender:sender});
  runtime.ready();
  saveTestWorkout(runtime,0);
  runtime.send({SHARING_CHOICE:2});
  runtime.send({REQUEST_HISTORY:1});
  assert.strictEqual(timers.size,0);
  saveTestWorkout(runtime,1);
  assert.strictEqual(timers.size,1);
  runtime.save({sharingChoice:1});
  assert.strictEqual(timers.size,0);
  runtime.save({sharingChoice:2});
  saveTestWorkout(runtime,2);
  tick();
  assert.strictEqual(sent.length,1);
  assert.ok(sent[0].permitted());
  var rows=sent[0].body.counters;
  assert.ok(rows.some(function(r){return r.metric==='first_sport' && r.bin==='cycling';}));
  assert.ok(!rows.some(function(r){return r.metric==='feature';}));
  runtime.save({sharingChoice:1});
  runtime.save({sharingChoice:2});
  assert.strictEqual(aborted,1);
  assert.strictEqual(sent[0].permitted(),false);
  sent[0].done(503);
  assert.strictEqual(timers.size,0);
});

run('local diagnostics are optional, bounded and survive a restart without exporting identifiers', function() {
  var storage = createMemoryStorage();
  var store = ActivityStore.createActivityStore({storage:storage,sharing:true});
  var diagnostic = require('../src/pkjs/delivery_diagnostics');
  var pending, timers = [];
  var options = {sharing:true,testSender:{
    setTimeoutFn:function(fn){timers.push(fn);return fn;},
    clearTimeoutFn:function(){},
    transport:function(body,permitted,done){pending=done;return {abort:function(){}};}
  }};
  var phone = launchRuntime(storage,options);
  phone.ready();
  assert.ok(!phone.config().includes('id="diagnostics"'));
  phone.save({sharingChoice:2});
  assert.strictEqual(store.getDiagnosticEvents(),null);
  saveTestWorkout(phone,1);
  timers.shift()();
  pending(204);
  assert.strictEqual(store.getDiagnosticEvents(),null);
  assert.ok(phone.config().includes('1. submitted'));
  phone.save({localDiagnostics:true});
  for(var i=0;i<150;i++){diagnostic.record(store,'ready');}
  diagnostic.record(store,'private-secret');
  assert.strictEqual(store.getDiagnosticEvents().length,128);
  assert.ok(!store.getDiagnosticEvents().includes('private-secret'));
  var time=Date.now();
  Date.now=function(){return time+60000;};
  timers=[];
  saveTestWorkout(phone,2);
  timers.shift()();
  pending(503);
  phone=launchRuntime(storage,options);
  phone.ready();
  var text=phone.config().split('aria-label="Local diagnostics">')[1].split('</textarea>')[0];
  assert.ok(text.includes('1. pending'));
  assert.ok(text.includes('2. submitted'));
  assert.ok(text.includes('Workout saved\nStatistics queued\nSending statistics\nDelivery result 503'));
  assert.ok(!text.includes(store.getSubmissions()[0].key));
  assert.ok(!text.includes('cycling'));
  var entries=store.getSubmissions();
  phone.save({localDiagnostics:false});
  assert.strictEqual(store.getDiagnosticEvents(),null);
  assert.deepStrictEqual(store.getSubmissions(),entries);
  phone.save({localDiagnostics:true});
  phone.ready();
  phone.save({sharingChoice:1,localDiagnostics:true});
  assert.strictEqual(store.getDiagnosticEvents(),null);
  assert.ok(!phone.config().includes('id="diagnostics"'));
});

function recoverySession() {
  var storage = createMemoryStorage();
  var now = 1800000000000;
  Date.now = function() { return now; };
  var store = ActivityStore.createActivityStore({storage:storage, sharing:true});
  var phone, id;
  function launch(wait) {
    now += 10000;
    phone = launchRuntime(storage, {sharing:true, manualGps:!!wait, testSender:{
      setTimeoutFn:function(){return 1;},clearTimeoutFn:function(){},
      transport:function(){throw Error('Unexpected network');}
    }});
    phone.ready();
  }
  function send(name) {
    var message = {ACTIVITY_ID:id};
    message[name]=1;
    phone.send(message);
  }
  launch();
  return {
    storage:storage, store:store, restart:launch, send:send,
    grant:function(choice){phone.save({sharingChoice:choice});},
    fix:function(){phone.fix(undefined,'watch');},
    start:function(){
      now += 10000;
      phone.send({REQUEST_GPS:1,GPS_REQUEST_ID:5});
      phone.send({START_ACTIVITY:1,ACTIVITY_TYPE:1});
      id = latestMessageWith(phone.messages,'ACTIVITY_STATE',1).ACTIVITY_ID;
      return id;
    },
    counts:function(){
      var entry=store.getSubmissions()[0], counts={};
      assert.ok(entry && entry.body.indexOf('pt-')===-1);
      JSON.parse(entry.body).counters.forEach(function(row){
        if(row.metric==='recovery'){counts[row.bin]=row.count;}
      });
      return counts;
    }
  };
}

run('eligible recovery survives repeated restarts, waits for GPS and queues one save', function(){
  var f=recoverySession();
  f.grant(2);
  var key=f.start();
  f.restart();
  f.restart(true);
  f.send('RECOVER_ACTIVITY');
  assert.ok(!f.store.recoveryCounts());
  f.fix();
  assert.strictEqual(f.store.recoveryCounts().resumed,1);
  f.restart();
  f.send('RECOVER_ACTIVITY');
  f.send('FINISH_ACTIVITY');
  f.send('FINISH_ACTIVITY');
  assert.deepStrictEqual(f.counts(),{offered:2,resumed:2});
  assert.strictEqual(f.store.getSubmissions().length,1);
  assert.strictEqual(f.store.getUsageCounters().lifetime,1);
  assert.ok(!f.store.matchesUsageActivity(key));
  assert.ok(!f.store.recoveryCounts());
});

run('saving without resuming counts the decision before the batch is queued', function(){
  var f=recoverySession();
  f.grant(2);
  f.start();
  f.restart();
  f.send('FINISH_ACTIVITY');
  assert.deepStrictEqual(f.counts(),{offered:1,saved:1});
});

run('discard counts survive a restart until a later eligible save, without an extra workout',function(){
  var f=recoverySession();
  f.grant(2);
  f.start();
  f.restart();
  f.send('DISCARD_ACTIVITY');
  assert.strictEqual(f.store.getSubmissions().length,0);
  assert.strictEqual(f.store.getActivities().length,0);
  f.restart();
  f.start();
  f.send('FINISH_ACTIVITY');
  assert.deepStrictEqual(f.counts(),{offered:1,discarded:1});
  assert.strictEqual(f.store.getUsageCounters().lifetime,1);
  f.start();
  f.send('FINISH_ACTIVITY');
  assert.deepStrictEqual(f.counts(),{});
});

run('a restored draft cannot grant itself consent after a withdrawal, late opt-in or ID mismatch',function(){
  ['withdraw','late','mismatch'].forEach(function(mode){
    var f=recoverySession();
    if(mode!=='late'){f.grant(2);}
    f.start();
    if(mode==='withdraw'){f.grant(1);}
    if(mode==='mismatch'){f.store.startUsageActivity('wrong');}
    f.grant(2);
    f.restart();
    f.send('RECOVER_ACTIVITY');
    f.send('FINISH_ACTIVITY');
    assert.strictEqual(f.store.getActivities().length,1);
    assert.strictEqual(f.store.getSubmissions().length,0);
    assert.strictEqual(f.store.getUsageCounters(),null);
    assert.ok(!f.store.recoveryCounts());
  });
});

function recording(storage) {
  var phone = launchRuntime(storage);
  phone.ready();
  phone.send({REQUEST_GPS:1});
  phone.send({START_ACTIVITY:1, ACTIVITY_TYPE:1});
  return phone;
}

run('failed final checkpoint and history writes keep the latest recording for retry', function() {
  var storage = createMemoryStorage(), clock = 1800000000000;
  Date.now = function() { return clock; };
  var phone = recording(storage);
  clock += 60000;
  phone.send({REQUEST_ACTIVITY_STATE:1});
  var write = storage.setItem;
  storage.setItem = function() { throw Error('quota'); };
  clock += 120000;
  phone.send({PAUSE_ACTIVITY:1});
  phone.send({FINISH_ACTIVITY:1});
  assert.strictEqual(latestMessageWith(phone.messages,'ACTIVITY_STATE',3).ACTIVITY_MOVING_S,180);
  storage.setItem = write;
  clock += 20000;
  phone.send({FINISH_ACTIVITY:1});
  assert.strictEqual(JSON.parse(storage.getItem(ActivityStore.ACTIVITIES_KEY))[0].movingTimeS,180);
});

run('failed draft cleanup cannot resurrect an already committed activity', function() {
  var storage = createMemoryStorage(), phone = recording(storage);
  var remove = storage.removeItem;
  storage.removeItem = function() { throw Error('interrupted'); };
  phone.send({FINISH_ACTIVITY:1});
  storage.removeItem = remove;
  assert.ok(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY));
  var next = launchRuntime(storage);
  next.ready();
  assert.strictEqual(latestMessageWith(next.messages,'ACTIVITY_STATE',3),null);
  assert.strictEqual(storage.getItem(ActivityStore.ACTIVE_ACTIVITY_KEY),null);
});

run('direct recovered save honours offline pauses without counting downtime', function() {
  [0, 40000, 90000].forEach(function(end) {
    var storage = createMemoryStorage(), base = 1800000000000, clock = base;
    Date.now = function() { return clock; };
    var phone = recording(storage);
    for (var i=1;i<=6;i++) {
      clock += 10000;
      navigator.geolocation.watchSuccess({coords:{latitude:51.5074+i*0.00018,longitude:-0.1278,accuracy:5}});
    }
    phone.send({REQUEST_ACTIVITY_STATE:1});
    clock += 30000;
    var restarted = launchRuntime(storage);
    restarted.ready();
    var bytes = Buffer.alloc(12);
    bytes.writeUIntLE(base+20000,0,6);
    if (end) bytes.writeUIntLE(base+end,6,6);
    restarted.send({FINISH_ACTIVITY:1, PAUSE_WINDOWS:Array.from(bytes)});
    var row = JSON.parse(storage.getItem(ActivityStore.ACTIVITIES_KEY))[0];
    assert.strictEqual(row.movingTimeS,end===40000?40:20);
    assert.ok(row.points.length && row.points.every(function(p) {
      return p.t < base+20000 || (end && p.t >= base+end);
    }));
  });
});

run('automatic recovery expires during GPS search and manual resume remains available', function() {
  var storage = createMemoryStorage(), clock = 1800000000000;
  Date.now = function() { return clock; };
  var id = latestMessageWith(recording(storage).messages,'ACTIVITY_STATE',1).ACTIVITY_ID;
  clock += 30000;
  var phone = launchRuntime(storage,{manualGps:true});
  phone.ready();
  phone.send({RECOVER_ACTIVITY:1,AUTO_RESUME:1,ACTIVITY_ID:id});
  assert.ok(latestMessageWith(phone.messages,'RECOVERY_MESSAGE','WAITING FOR GPS'));
  clock += 3600000;
  phone.fix();
  phone.send({RECOVER_ACTIVITY:1,AUTO_RESUME:1,ACTIVITY_ID:id});
  assert.strictEqual(latestMessageWith(phone.messages,'ACTIVITY_STATE',1),null);
  phone.send({RECOVER_ACTIVITY:1,ACTIVITY_ID:id});
  assert.ok(latestMessageWith(phone.messages,'ACTIVITY_STATE',1));
});

run('transient draft and history read errors cannot hide or resurrect workouts',function(){
  var storage = createMemoryStorage();
  recording(storage);
  var get = storage.getItem, failures = 2;
  storage.getItem = function(key) {
    if (key===ActivityStore.ACTIVE_ACTIVITY_KEY && failures-- > 0) { throw Error('unavailable'); }
    return get(key);
  };
  var phone = launchRuntime(storage);
  phone.ready();
  assert.ok(get(ActivityStore.ACTIVE_ACTIVITY_KEY));
  phone.send({START_ACTIVITY:1,ACTIVITY_TYPE:0});
  assert.ok(latestMessageWith(phone.messages,'ACTIVITY_STATE',3));
  var draft = get(ActivityStore.ACTIVE_ACTIVITY_KEY);
  phone.send({FINISH_ACTIVITY:1});
  storage.setItem(ActivityStore.ACTIVE_ACTIVITY_KEY,draft);
  failures = 1;
  storage.getItem = function(key) {
    if (key===ActivityStore.ACTIVITIES_KEY && failures-- > 0) { throw Error('unavailable'); }
    return get(key);
  };
  phone = launchRuntime(storage);
  phone.ready();
  assert.strictEqual(latestMessageWith(phone.messages,'ACTIVITY_STATE',3),null);
  assert.strictEqual(get(ActivityStore.ACTIVE_ACTIVITY_KEY),null);
});
