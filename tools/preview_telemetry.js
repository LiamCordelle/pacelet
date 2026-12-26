// Synthetic inputs only. Reuse the shipping counter storage and report builder.
var memory = {};
var store = require('../src/pkjs/activity_store').createActivityStore({
  storage: {
    getItem: function(key) { return memory[key] || null; },
    setItem: function(key, value) { memory[key] = value; }
  }
});
var clock = Date.UTC(2026, 0, 1);
var usage = require('../src/pkjs/telemetry').createTelemetry({
  store: store,
  nowMs: function() { return clock; }
});

function workout(day, type, metres, seconds, pauses) {
  clock = Date.UTC(2026, 0, day);
  usage.acquisition('start');
  clock += 8200;
  usage.acquisition('locked');
  usage.start();
  usage.signals(1 | 16);
  if (day % 2 === 0) { usage.feature('route'); }
  usage.finish(true, type, metres, seconds, seconds + 50 * pauses, pauses, 0, 0);
}

store.setUsageChoice(2);
usage.settings(0, true, true, false, 'android');
workout(1, 'running', 5000, 1350, 0);
workout(2, 'running', 6000, 1710, 1);
workout(4, 'running', 8000, 2400, 2);
workout(6, 'running', 10000, 2850, 0);
workout(7, 'cycling', 32801, 4850, 1);
workout(8, 'walking', 3500, 2270, 0);
usage.outcome('strava', 'uploading');
usage.outcome('strava', 'uploaded');
usage.feature('history');
usage.outcome('tcx', 'prepared');
usage.acquisition('start');
usage.acquisition('cancelled');
usage.outcome('recovery', 'resumed');
clock = Date.UTC(2026, 1, 1);
usage.ready();
console.log(JSON.stringify(usage.snapshot(), null, 2));
