// Only the sharing build supplies a local submission store. Never pass a
// workout object, location, credentials or a configurable URL to the sender.
var MAX_REPORTS = 96;
var SEND_DELAY = 1000;
var BACKOFF = 60000;
var TIMEOUT = 10000;

function createDelivery(options) {
  return createQueue(options, null);
}

function createBatchDelivery(options) {
  return createQueue(options, require('./telemetry_batch').createBatch(!!options && !!options.submissionStore));
}

function createQueue(options, batch) {
  if (!options || options.enabled !== true || typeof options.canSend !== 'function') {
    return null;
  }
  // Test builds may supply an authenticated sender. Never fall back to
  // the unsigned path if a configured transport is unavailable.
  var diagnostic = options.diagnostic || function() {};
  var transport = options.transport;
  if (typeof transport !== 'function') { return null; }
  // The local reduced-volume pilot spaces reports and randomises their order.
  var reduced = !batch && options.reduced === true;
  var nextDelay = batch ? 0 : SEND_DELAY;
  var random = options.random || Math.random;
  // Fixtures without a scoped store use a volatile calendar.
  var calendar = null;
  var suspended = false;
  var allowed = require('./telemetry_bins.json');
  var later = options.setTimeoutFn || setTimeout;
  var cancel = options.clearTimeoutFn || clearTimeout;
  var queue = [];
  var timer = null;
  var active = null;
  var now = options.nowMs || Date.now;
  var notBefore = 0;
  var outbox = batch && options.submissionStore ?
    require('./telemetry_outbox').createOutbox(options.submissionStore, now) : null;
  if (outbox && permitted()) { outbox.pending(); } // Prune on startup without sending.


  function abort(request) {
    try { request.abort(); } catch (ignored) {}
  }

  function reset() {
    if (batch) { batch.reset(); calendar = null; }
    queue = [];
    notBefore = 0;
    if (timer !== null) { cancel(timer); }
    timer = null;
    var pending = active;
    active = null;
    if (pending) {
      cancel(pending.watchdog);
      abort(pending.xhr);
    }
  }

  function permitted() {
    try {
      if (!suspended && options.canSend() === true) { return true; }
    } catch (ignored) {}
    reset();
    return false;
  }

  function schedule(delay) {
    if (timer !== null || active) { return; }
    try {
      if (reduced && delay === SEND_DELAY) {
        // 1–5 seconds initially, then 15–45 seconds between independent metrics.
        delay = Math.max(notBefore - now(), 1000 + Math.floor(random() * 4000));
      }
      timer = later(sendNext, delay);
    } catch (ignored) { reset(); }
  }

  function sendNext() {
    timer = null;
    if (!queue.length || !permitted()) { return; }
    var index = reduced ? Math.floor(random() * queue.length) : 0;
    var entry = queue.splice(index, 1)[0];
    if (outbox && !outbox.pending().some(function(e) { return e.body === entry; })) {
      if (queue.length) { schedule(nextDelay); }
      return;
    }
    var pending = {xhr: null, watchdog: null, body: entry};
    active = pending;
    diagnostic('sending');

    function finish(status, stop) {
      if (active !== pending) { return; }
      active = null;
      if (pending.watchdog !== null) { cancel(pending.watchdog); }
      if (stop) { abort(pending.xhr); }
      if (!permitted()) { return; }
      diagnostic(stop ? 'timeout' : status ? 'http' + status : 'offline');
      if (status === 401 || status === 403 || (status >= 300 && status < 400)) {
        diagnostic('suspended');
        suspended = true;
        reset();
        return;
      }
      if (status === 204 && outbox) { outbox.acknowledge(entry); }
      // An edge rejection or lost reply need not tell us whether D1 committed.
      if (reduced && status === 204) { notBefore = now() + 15000 + Math.floor(random() * 30000); }
      if (status !== 204) { schedule(BACKOFF); }
      else if (queue.length) { schedule(nextDelay); }
    }

    try {
      pending.watchdog = later(function() { finish(0, true); }, TIMEOUT);
      pending.xhr = transport(batch ? entry : JSON.stringify(entry.report), function() {
        return active === pending && permitted();
      }, finish);
    } catch (ignored) { finish(0, false); }
  }

  function increment(metric, bin, sport) {
    if (!permitted() || typeof metric !== 'string' ||
        (sport !== undefined && typeof sport !== 'string')) { return; }
    var key = metric + '/' + (sport || '');
    var labels = allowed[key];
    bin = typeof bin === 'number' ? String(bin) : bin;
    if (!labels || labels.indexOf(bin) < 0) { return; }
    var limit = reduced ? (metric === 'weekly_active' ? 1 : 4) : 64;
    var entry;
    for (var i = queue.length - 1; i >= 0; i--) {
      var candidate = queue[i];
      if (candidate.key !== key || candidate.count >= limit) { continue; }
      var bins = candidate.report.bins;
      if (bins[bin] || Object.keys(bins).length < 16) {
        entry = candidate;
        break;
      }
    }
    if (!entry) {
      if (queue.length >= MAX_REPORTS) { return; }
      var report = {schema: 2, metric: metric, bins: {}};
      if (sport) { report.activity = sport; }
      entry = {key: key, count: 0, report: report};
      queue.push(entry);
    }
    entry.report.bins[bin] = (entry.report.bins[bin] || 0) + 1;
    entry.count++;
    schedule(SEND_DELAY);
  }

  // Trigger at most one old submission. A successful Strava upload prefers
  // its own activity. Skip queued and in-flight work, even during backoff.
  function retry(preferred) {
    if (!outbox || !permitted() || queue.length >= 4) { return; }
    var pending = outbox.pending();
    var candidate;
    for (var i = 0; i < pending.length; i++) {
      var entry = pending[i];
      if (queue.indexOf(entry.body) >= 0 || (active && active.body === entry.body)) { continue; }
      if (!candidate || entry.key === preferred) { candidate = entry; }
    }
    if (candidate) {
      diagnostic('retry');
      queue.push(candidate.body);
      schedule(nextDelay);
    }
  }

  function flush(workout, key, nextCalendar, reads) {
    if (!permitted()) {
      if (suspended) { diagnostic('suspended'); }
      return;
    }
    var body = batch.take(workout);
    if (outbox) {
      if (!workout) { return; }
      if (!body) { diagnostic('rejected'); return; }
      var recorded = outbox.record(key, body, nextCalendar, reads);
      if (!recorded) { diagnostic('unqueued'); return; }
      diagnostic('queued');
      body = recorded.body;
    }
    if (body && queue.length < (outbox ? 10 : 4)) {
      queue.push(body);
      schedule(nextDelay);
      retry();
    }
  }

  if (batch) {
    return {
      reset: reset,
      permitted: permitted,
      periodStore: {
        getUsageCounters: function() { return calendar; },
        setUsageCounters: function(value) { calendar = value; return true; }
      },
      start: function() { if (permitted()) { batch.start(); } },
      increment: function(metric, bin, sport) {
        if (permitted()) { batch.increment(metric, bin, sport); }
      },
      importHistory: function(reports) {
        if (!outbox || !permitted()) { return false; }
        var bodies = outbox.importHistory(reports);
        if (!bodies) { return false; }
        queue = queue.concat(bodies);
        if (bodies.length) { schedule(nextDelay); }
        return true;
      },
      discardWorkout: function() { batch.reset(); },
      retry: retry,
      flushWorkout: function(key, nextCalendar, reads) { flush(true, key, nextCalendar, reads); },
      flushUsage: function() { flush(false); }
    };
  }
  return {increment: increment, reset: reset};
}

module.exports = {createDelivery: createDelivery, createBatchDelivery: createBatchDelivery};
