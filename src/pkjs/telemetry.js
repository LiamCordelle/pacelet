// Local counting works independently of the optional delivery service.
var VERSION = require('../../package.json').version;
var Periods = require('./usage_periods');
var OUTCOMES = {
  recovery: ['offered', 'resumed', 'saved', 'discarded'],
  tcx: ['prepared', 'failed'],
  strava: ['uploading', 'uploaded', 'failed', 'unconfirmed', 'retry']
};
var FEATURES = ['history', 'history_detail', 'button_guide', 'laps', 'route'];

function valid(n) {
  return typeof n === 'number' && isFinite(n) && n >= 0;
}

function distance(m) {
  if (m >= 200000) { return '200km_plus'; }
  var step = m < 1000 ? 250 : m < 20000 ? 1000 : m < 50000 ? 2000 :
    m < 100000 ? 5000 : 10000;
  return Math.round(m / step) * step / 1000 + 'km';
}

function duration(seconds) {
  var minutes = seconds / 60;
  if (minutes >= 480) { return '480min_plus'; }
  var step = minutes < 10 ? 1 : minutes < 120 ? 5 : minutes < 240 ? 15 : 30;
  return Math.round(minutes / step) * step + 'min';
}

function paceTime(s) {
  return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + s % 60;
}

function pace(seconds, metres, walking) {
  var s = seconds * 1000 / metres;
  var low = walking ? 360 : 180;
  var high = walking ? 1800 : 900;
  if (s < low) { return 'under_' + paceTime(low) + '/km'; }
  if (s >= high) { return paceTime(high) + '/km_plus'; }
  var start = Math.floor(s / 10) * 10;
  return paceTime(start) + '-' + paceTime(start + 9) + '/km';
}

// Share only the same rounded measurements available on older saves.
function exercise(add, type, metres, seconds) {
  add('activity', type);
  add('distance', distance(metres), type);
  add('moving_duration', duration(seconds), type);
  if (metres && seconds) {
    if (type === 'cycling') {
      var speed = metres * 3.6 / seconds;
      add('speed', speed < 5 ? 'under_5kmh' : speed >= 50 ? '50kmh_plus' :
        Math.round(speed) + 'kmh', type);
    } else {
      add('pace', pace(seconds, metres, type === 'walking'), type);
    }
  }
}

function createTelemetry(options) {
  var store = options.store;
  var delivery = options.delivery;
  var recoveryStore = options.recoveryStore;
  var restoredKey;
  var periodStore = options.periodStore || (delivery && delivery.periodStore) || store;
  var now = options.nowMs || Date.now;
  var searching, recording, seen, totals;
  function reset() {
    searching = null;
    recording = false;
    restoredKey = null;
    seen = {};
    totals = {};
    if (delivery) { delivery.reset(); }
  }
  reset();

  function guarded(fn) {
    return function() {
      try {
        if (store.getUsageChoice() !== 2 || (delivery && delivery.permitted && !delivery.permitted())) {
          reset();
          return;
        }
        return fn.apply(null, arguments);
      } catch (ignored) {
        // Best effort only. Never log payloads or interfere with recording.
      }
    };
  }

  // Each histogram describes one measurement. No sample order, timestamps,
  // shared workout key, settings or version are attached to its bins.
  function increment(metric, bin, type) {
    var key = metric + (type ? '_' + type : '');
    if (!totals[key]) {
      totals[key] = {schema: 2, metric: metric, bins: {}};
      if (type) { totals[key].activity = type; }
    }
    var bins = totals[key].bins;
    bins[bin] = (bins[bin] || 0) + 1;
    if (delivery) {
      try { delivery.increment(metric, bin, type); } catch (ignored) {}
    }
  }

  function begin() {
    searching = null;
    recording = true;
    seen.laps = seen.route = false;
    if (delivery && delivery.start) { delivery.start(); }
  }

  function includeRecoveryCounts() {
    var counts = recoveryStore && recoveryStore.recoveryCounts();
    if (!counts) { return; }
    var outcomes = ['resumed', 'saved', 'discarded'];
    if (!outcomes.every(function(k) { return valid(counts[k]) && counts[k] % 1 === 0; }) ||
        counts.resumed + counts.saved + counts.discarded > 16) { return; }
    outcomes.forEach(function(k) {
      for (var n = 0; n < counts[k]; n++) {
        increment('recovery', 'offered');
        increment('recovery', k);
      }
    });
  }

  function feature(name) {
    if (FEATURES.indexOf(name) < 0 || seen[name]) { return; }
    if ((name === 'route' || name === 'laps') && !recording) { return; }
    seen[name] = true;
    increment('feature', name);
  }

  return {
    reset: reset,
    // For the synthetic preview and deterministic tests only.
    snapshot: guarded(function() {
      return Object.keys(totals).sort().map(function(key) {
        var row = totals[key];
        var result = {schema: 2, metric: row.metric, bins: {}};
        if (row.activity) { result.activity = row.activity; }
        Object.keys(row.bins).sort().forEach(function(bin) { result.bins[bin] = row.bins[bin]; });
        return result;
      });
    }),
    ready: guarded(function() {
      // A release closes periods only when it can also queue their totals.
      if (!recoveryStore) { Periods.update(periodStore, now(), increment); }
    }),
    acquisition: guarded(function(status) {
      if (status === 'start') {
        searching = now();
      } else if (searching !== null && ['locked', 'failed', 'cancelled'].indexOf(status) >= 0) {
        if (status === 'locked') {
          var ms = now() - searching;
          increment('gps_lock', ms < 5000 ? 'under_5s' : ms < 15000 ? '5_15s' :
            ms < 30000 ? '15_30s' : ms < 60000 ? '30_60s' : '60s_plus');
        }
        searching = null;
        increment('gps', status);
      }
    }),
    start: guarded(function(key) {
      restoredKey = null;
      begin();
      if (recoveryStore) { recoveryStore.startUsageActivity(key); }
    }),
    restore: guarded(function(key) {
      if (!recoveryStore || !recoveryStore.matchesUsageActivity(key)) { return; }
      restoredKey = key;
      begin();
    }),
    feature: guarded(feature),
    signals: guarded(function(flags) {
      if (!valid(flags) || flags > 1023 || flags % 1 !== 0) { return; }
      if (flags & 1) { feature('laps'); }
      if (flags & 2) { feature('history_detail'); }
      if (flags & 4) { feature('button_guide'); }
      if (flags & 8) { increment('connection', 'reconnected'); }
      if (!recording) { return; }
      ['under_5s', '5_15s', '15s_plus'].forEach(function(bin, i) {
        if (flags & (16 << i)) { increment('laps_view', bin); }
        if (flags & (128 << i)) { increment('route_view', bin); }
      });
    }),
    settings: guarded(function(motion, enabled, configured, auto, platform) {
      if (seen.settings) { return; }
      seen.settings = true;
      increment('app_version', VERSION);
      if ([0, 1, 2].indexOf(motion) >= 0) {
        increment('motion', ['full', 'key_moments', 'off'][motion]);
      }
      increment('strava_enabled', enabled === true ? 'yes' : 'no');
      increment('strava_configured', configured === true ? 'yes' : 'no');
      increment('strava_auto', auto === true ? 'yes' : 'no');
      if (platform === 'ios' || platform === 'android') { increment('platform', platform); }
    }),
    outcome: guarded(function(event, result) {
      if (typeof event !== 'string' || !Object.prototype.hasOwnProperty.call(OUTCOMES, event) ||
          OUTCOMES[event].indexOf(result) < 0) { return; }
      if (event === 'strava' && recoveryStore) {
        recoveryStore.recordUploadOutcome(result);
        return;
      }
      if (event === 'recovery' && recoveryStore) {
        // A draft can be reopened many times before a single decision.
        if (!restoredKey || result === 'offered') { return; }
        recoveryStore.recordRecovery(restoredKey, result);
        restoredKey = null;
        if (result === 'discarded') {
          recording = false;
          if (delivery && delivery.discardWorkout) { delivery.discardWorkout(); }
        }
        return;
      }
      if (event === 'recovery' && result === 'discarded') { recording = false; }
      increment(event, result);
    }),
    shareHistory: guarded(function() {
      if (!delivery || !delivery.importHistory || store.historyUsed()) { return false; }
      var reports = [];
      store.historyMeasurements().forEach(function(a) {
        if (Periods.types.indexOf(a.type) < 0 || !valid(a.distanceM) || !valid(a.movingTimeS)) { return; }
        var batch = require('./telemetry_batch').createBatch();
        batch.start();
        exercise(function(metric, bin, sport) {
          batch.increment('history_' + metric, bin, sport);
        }, a.type, a.distanceM, a.movingTimeS);
        var body = batch.take(true);
        if (body) { reports.push({key: a.id, body: body}); }
      });
      return delivery.importHistory(reports);
    }),
    uploaded: guarded(function(activityId) {
      if (delivery && delivery.retry) { delivery.retry(activityId); }
    }),
    finish: guarded(function(saved, type, metres, seconds, elapsed, pauses, gaps, recoveries, activityId) {
      if (!saved) { increment('save', 'failed'); return; }
      if (!recording) {
        if (options.diagnostic) { options.diagnostic('skipped'); }
        return;
      }
      recording = false;
      if (Periods.types.indexOf(type) < 0 ||
          ![metres, seconds, elapsed, pauses, gaps, recoveries].every(valid)) {
        if (options.diagnostic) { options.diagnostic('invalid'); }
        return;
      }
      var reads = recoveryStore && recoveryStore.usageReadFailures();
      includeRecoveryCounts();
      var uploads = recoveryStore && recoveryStore.uploadCounts();
      if (uploads) {
        OUTCOMES.strava.forEach(function(result) {
          for (var i = 0; i < Math.min(8, uploads[result]); i++) {
            increment('strava', result);
          }
        });
      }
      increment('save', 'saved');
      exercise(increment, type, metres, seconds);
      increment('elapsed_duration', duration(elapsed), type);
      increment('pauses', pauses <= 5 ? Math.floor(pauses) : pauses <= 10 ? '6_10' : '11_plus', type);
      if (elapsed > 0) {
        increment('paused_percent', Math.max(0, Math.round((elapsed - seconds) * 20 / elapsed)) * 5, type);
      }
      increment('gps_gaps', gaps === 0 ? 'none' : gaps === 1 ? 'one' : 'multiple');
      increment('gps_recoveries', recoveries === 0 ? 'none' : recoveries === 1 ? 'one' : 'multiple');
      // Persist the new calendar and consume deferred outcomes atomically
      // with the outbox entry. No checkpoint is lost on a failed queue write.
      var calendar;
      var periods = recoveryStore && delivery ? {
        getUsageCounters: periodStore.getUsageCounters,
        setUsageCounters: function(next) { calendar = next; return true; }
      } : periodStore;
      Periods.update(periods, now(), increment, {type: type, metres: metres, seconds: seconds});
      if (delivery && delivery.flushWorkout) { delivery.flushWorkout(activityId, calendar, reads); }
    })
  };
}

module.exports = { createTelemetry: createTelemetry };
