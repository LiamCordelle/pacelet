// Local experiment. Intercepts individual increments, never reads the preview
// snapshot, saved workouts, calendar state or any identifying information.
var delivery = require('../../src/pkjs/telemetry_delivery.js');

function create(options) {
  if (!options || ['usage', 'sample', 'detail'].indexOf(options.mode) < 0 ||
      typeof options.canSend !== 'function') { return null; }
  var random = options.random || Math.random;
  var queue = delivery.createDelivery({
    enabled: options.enabled, canSend: options.canSend, transport: options.transport,
    setTimeoutFn: options.setTimeoutFn, clearTimeoutFn: options.clearTimeoutFn,
    reduced: true, random: random, nowMs: options.nowMs
  });
  if (!queue) { return null; }
  var rateSport;
  function reset() {
    rateSport = null;
    queue.reset();
  }
  function increment(metric, bin, sport) {
    try {
      if (options.canSend() !== true) { reset(); return; }
      if (options.mode === 'usage') {
        if (metric === 'weekly_active') { queue.increment(metric, bin); }
        return;
      }
      // finish() emits distance before pace/speed. Never substitute distance
      // for a missing pace, which would oversample zero-time activities.
      if (metric === 'distance') {
        rateSport = null;
        if (options.mode === 'detail' || random() < 0.5) {
          queue.increment(metric, bin, sport);
          if (options.mode === 'sample') { return; }
        }
        rateSport = sport;
      } else if (rateSport && sport === rateSport && (metric === 'pace' || metric === 'speed')) {
        rateSport = null;
        queue.increment(metric, bin, sport);
      }
    } catch (ignored) { reset(); }
  }
  return {increment: increment, reset: reset};
}

module.exports = {create: create};
