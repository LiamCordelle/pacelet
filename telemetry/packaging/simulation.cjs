// Copied into the isolated Dev SDK project only.
var Tracker = require('./tracker_core');

exports.geolocation = {
  getCurrentPosition: function(ok) {
    ok({coords: {latitude: 0, longitude: 0, accuracy: 5}});
  },
  watchPosition: function() { return 1; },
  clearWatch: function() {}
};

exports.storage = function(storage) {
  var prefix = 'paceletSimV1:';
  return {
    getItem: function(key) { return storage.getItem(prefix + key); },
    setItem: function(key, value) { storage.setItem(prefix + key, value); },
    removeItem: function(key) { storage.removeItem(prefix + key); }
  };
};

exports.strava = {
  maybeUpload: function() {},
  resumePendingUploads: function() {},
  retryActivity: function() { return {error: 'Simulation only'}; },
  exchangeAuthorizationCode: function(done) { done(null); }
};

// Replay a synthetic track on a virtual clock at save. Preserve the watch's
// activity ID for normal save acknowledgements and history lookups.
exports.complete = function(activity) {
  if (!activity) { return null; }
  var type = ['walking', 'running', 'cycling'].indexOf(activity.type);
  var metres = [3000, 5000, 20000][type];
  var seconds = [1800, 1425, 3000][type];
  var time = activity.finishedAt - seconds * 1000;
  var core = Tracker.createTrackerCore({nowMs: function() { return time; }});
  function point(m) {
    return {lat: m / 111194.92664, lon: 0, accuracy: 5, timestamp: time};
  }
  core.startActivity(point(0), type);
  for (var i = 1; i <= seconds / 15; i++) {
    time += 15000;
    core.recordPosition(point(metres * i * 15 / seconds));
  }
  var simulated = core.finishActivity(null);
  simulated.id = activity.id;
  return simulated;
};
