// The activity key is a local lookup only. Only the validated body goes on
// the wire. Retries never reconstruct a report from saved activities.
var Batch = require('./telemetry_batch');
var WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
var LIMIT = 10;

function submissionId() {
  var bytes = new Uint8Array(16);
  var id = '';
  // A uniqueness token, never a credential. Some Pebble JS engines do not
  // expose Web Crypto. Never seed the fallback from activity or device data.
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (var i = 0; i < bytes.length; i++) { bytes[i] = Math.floor(Math.random() * 256); }
  }
  for (var j = 0; j < bytes.length; j++) { id += ('0' + bytes[j].toString(16)).slice(-2); }
  return id;
}

function encode(counters, id) {
  return JSON.stringify({schema: 4, submission: id, counters: counters});
}

// Rebuild stored counters through the same allowlist before every retry.
// Extra properties, malformed counts and noncanonical bodies fail closed.
function valid(body) {
  if (typeof body !== 'string' || body.length > 8192) { return false; }
  try {
    var value = JSON.parse(body);
    if (typeof value.submission !== 'string' || !/^[0-9a-f]{32}$/.test(value.submission) ||
        !Array.isArray(value.counters) || value.counters.length > 48) { return false; }
    var batch = Batch.createBatch();
    batch.start();
    value.counters.forEach(function(row) {
      if (!(row.count >= 1 && row.count <= 64 && row.count % 1 === 0)) { throw Error(); }
      for (var i = 0; i < row.count; i++) { batch.increment(row.metric, row.bin, row.activity); }
    });
    return encode(JSON.parse(batch.take(true)).counters, value.submission) === body;
  } catch (ignored) { return false; }
}

function createOutbox(store, now) {
  function read() {
    var entries = store.getSubmissions();
    if (!Array.isArray(entries)) { return []; }
    var result = [];
    var changed = entries.length > LIMIT;
    entries.slice(0, LIMIT).forEach(function(entry) {
      if (!entry || typeof entry.key !== 'string') { changed = true; return; }
      if (entry.status === 'pending') {
        var age = now() - entry.created;
        if (typeof entry.created !== 'number' || !(age >= 0 && age < WINDOW_MS) || !valid(entry.body)) {
          entry = {key: entry.key, status: 'expired'};
          changed = true;
        }
      }
      result.push(entry);
    });
    if (changed) { store.setSubmissions(result); }
    return result;
  }

  function record(key, body, calendar, reads) {
    if (!key || typeof key !== 'string') { return null; }
    var entries = read();
    if (entries.some(function(e) { return e.key === key; })) { return null; }
    var encoded = encode(JSON.parse(body).counters, submissionId());
    if (!valid(encoded)) { return null; }
    var entry = {key: key, status: 'pending', created: now(), body: encoded};
    entries.unshift(entry);
    return store.setSubmissions(entries.slice(0, LIMIT), key, calendar, reads) ? entry : null;
  }

  // Commit all entries and the one-time flag together before any request.
  function importHistory(reports) {
    var entries = read();
    var added = [];
    reports.forEach(function(report) {
      if (entries.length >= LIMIT || entries.some(function(e) { return e.key === report.key; })) { return; }
      var body = encode(JSON.parse(report.body).counters, submissionId());
      if (!valid(body)) { return; }
      entries.push({key: report.key, status: 'pending', created: now(), body: body});
      added.push(body);
    });
    return store.saveHistoryQueue(entries) ? added : null;
  }

  function acknowledge(body) {
    var entries = read();
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].status === 'pending' && entries[i].body === body) {
        entries[i] = {key: entries[i].key, status: 'submitted'};
        store.setSubmissions(entries);
        return;
      }
    }
  }

  function pending() {
    return read().filter(function(e) { return e.status === 'pending'; }).reverse();
  }
  return {importHistory: importHistory, record: record, pending: pending, acknowledge: acknowledge};
}

module.exports = {createOutbox: createOutbox};
