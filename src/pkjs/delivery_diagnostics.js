// Phone only. Keep a small list of fixed event codes on the sharing grant.
// Never copy console lines, responses, settings or workout fields into it.
var LIMIT = 128;
var labels = {
  start: 'Workout started',
  restore: 'Recording restored after restart',
  resumed: 'Recovered recording resumed',
  savedDraft: 'Saved directly from recovery',
  discarded: 'Recovered recording discarded',
  saved: 'Workout saved',
  failed: 'Workout save failed',
  skipped: 'Statistics skipped (no matching opted-in start)',
  invalid: 'Workout measurements incomplete',
  rejected: 'Statistics failed local validation',
  unqueued: 'Statistics could not be added to the queue',
  queued: 'Statistics queued',
  retry: 'Retry queued',
  sending: 'Sending statistics',
  timeout: 'Statistics timed out',
  offline: 'No HTTP response',
  suspended: 'Sending suspended for this session',
  uploaded: 'Strava upload confirmed',
  uploadFailed: 'Strava upload failed',
  ready: 'Phone session started'
};

function allowed(code) {
  return typeof code === 'string' && (Object.prototype.hasOwnProperty.call(labels, code) ||
    /^http[1-5][0-9]{2}$/.test(code));
}

function recent(grant) {
  return Array.isArray(grant.events) ? grant.events.slice(-LIMIT).filter(allowed) : [];
}

function record(store, code) {
  try {
    var events = store.getDiagnosticEvents();
    if (!events || !allowed(code)) { return; }
    events.push(code);
    store.setDiagnosticEvents(events.slice(-LIMIT));
  } catch (ignored) {} // Diagnostics must never prevent saving or delivery.
}

function summary(store, activities) {
  try {
    var events = store.getDiagnosticEvents();
    if (store.getUsageChoice() !== 2) { return null; }
    var entries = store.getSubmissions();
    var lines = ['Pacelet ' + require('../../package.json').version, 'Statistics, newest workout first'];
    activities.slice(0, 10).forEach(function(a, index) {
      var status = 'no delivery record';
      entries.some(function(e) {
        if (!e || !a.id || e.key !== a.id) { return false; }
        if (['submitted', 'pending', 'expired'].indexOf(e.status) >= 0) { status = e.status; }
        return true;
      });
      lines.push((index + 1) + '. ' + status);
    });
    if (events) {
      lines.push('', 'Recent events, oldest first');
      events.forEach(function(code) {
        lines.push(labels[code] || 'Delivery result ' + code.slice(4));
      });
    }
    return {enabled: !!events, text: lines.join('\n')};
  } catch (ignored) { return ''; }
}

module.exports = {recent: recent, record: record, summary: summary};
