// Phone-side schema 3. Only accept individual increments from the counter engine.
// Never read preview snapshots, activity records, credentials or storage here.
var allowed = require('./telemetry_bins.json');
var MAX_ROWS = 48;
var MAX_BYTES = 8192;
var MAX_COUNT = 64;

// Only locally generated live batches may shed low-priority app usage.
// Stored retries, history and the preview validator remain strict.
function createBatch(prioritizeWorkout) {
  var rows, invalid, started, units;
  function reset() {
    rows = [];
    units = 0;
    invalid = false;
    started = false;
  }
  reset();

  function increment(metric, bin, sport) {
    if (invalid) { return; }
    if (++units > 128 && !prioritizeWorkout) { invalid = true; return; }
    var scoped = sport !== undefined;
    if (typeof metric !== 'string' || !/^[a-z_]+$/.test(metric) ||
        (scoped && ['walking', 'running', 'cycling'].indexOf(sport) === -1)) {
      invalid = true;
      return;
    }
    var labels = allowed[metric + '/' + (sport || '')];
    if (typeof bin === 'number') { bin = String(bin); }
    if (!labels || labels.indexOf(bin) < 0) {
      invalid = true;
      return;
    }
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (row.metric === metric && row.bin === bin && row.activity === sport) {
        if (row.count === MAX_COUNT) {
          if (!prioritizeWorkout) { invalid = true; }
          return;
        }
        row.count++;
        return;
      }
    }
    if (rows.length === (prioritizeWorkout ? 96 : MAX_ROWS)) { invalid = true; return; }
    var next = {metric: metric, bin: bin, count: 1};
    if (scoped) { next.activity = sport; }
    rows.push(next);
  }

  function take(workout) {
    // A usage checkpoint cannot split an activity in progress.
    if (!workout && started) { return null; }
    var counters = rows;
    var discard = invalid || !rows.length || started !== workout;
    reset();
    if (discard) { return null; }
    var sport, saved = false, distance = false;
    for (var i = 0; i < counters.length; i++) {
      var row = counters[i];
      if (row.metric === 'activity') {
        if (sport || row.count !== 1) { return null; }
        sport = row.bin;
      }
      if (row.metric === 'save' && row.bin === 'saved') {
        if (row.count !== 1) { return null; }
        saved = true;
      }
      if (row.metric === 'distance') { distance = true; }
    }
    var historical = counters.filter(function(r) { return r.metric === 'history_activity'; });
    if (historical.length) {
      if (!workout || historical.length !== 1 || historical[0].count !== 1) { return null; }
      sport = historical[0].bin;
      var required = ['history_activity', 'history_distance', 'history_moving_duration',
        sport === 'cycling' ? 'history_speed' : 'history_pace'];
      for (var h = 0; h < counters.length; h++) {
        var index = required.indexOf(counters[h].metric);
        if (index < 0) { return null; }
        required.splice(index, 1);
      }
      if (required.indexOf('history_distance') >= 0 || required.indexOf('history_moving_duration') >= 0) {
        return null;
      }
      saved = distance = true;
    }
    if (!!sport !== workout || saved !== workout || distance !== workout) { return null; }
    var seen = {};
    for (var j = 0; j < counters.length; j++) {
      var item = counters[j];
      // Closed-week distances describe earlier totals, possibly for other sports.
      if (item.activity && item.metric !== 'weekly_km') {
        if (item.activity !== sport || item.count !== 1 || seen[item.metric]) { return null; }
        seen[item.metric] = true;
      }
    }
    if (prioritizeWorkout && workout) {
      // Keep exercise, recovery, completed periods and upload results ahead
      // of optional UI detail. Do not create another network request.
      var optional = ['route_view', 'laps_view', 'feature', 'connection', 'tcx',
        'gps_lock', 'gps', 'motion', 'platform', 'strava_auto', 'strava_enabled',
        'strava_configured', 'app_version'];
      var budget = 128;
      counters.sort(function(a, b) {
        function rank(row) {
          var index = optional.indexOf(row.metric);
          if (index >= 0) { return index + 2; }
          return row.metric === 'save' && row.bin === 'failed' ? 1 : 0;
        }
        return rank(a) - rank(b);
      });
      counters = counters.slice(0, MAX_ROWS).filter(function(row) {
        row.count = Math.min(row.count, budget);
        budget -= row.count;
        return row.count > 0;
      });
    }
    // Keep the order independent of feature use and button press sequence.
    counters.sort(function(a, b) {
      var left = [a.metric, a.activity, a.bin].join('/');
      var right = [b.metric, b.activity, b.bin].join('/');
      return left < right ? -1 : left > right ? 1 : 0;
    });
    var body = JSON.stringify({schema: 3, counters: counters});
    // Current vocabulary is ASCII. Fail closed if that assumption changes.
    return body.length <= MAX_BYTES && !/[^ -~]/.test(body) ? body : null;
  }

  return {increment: increment, reset: reset, start: function() { started = true; }, take: take};
}

module.exports = {createBatch: createBatch};
