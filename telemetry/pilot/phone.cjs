// Inject only into the isolated test harness. No pilot secrets in the PBW.
var transport = require('./report.cjs');
function routes(version) {
  return {domain:'pacelet-'+version,challenge:'/'+version+'/challenge',report:'/'+version+'/report',
    challengeHeader:'X-Pacelet-Challenge',macHeader:'X-Pacelet-MAC'};
}
var PATHS = routes('v2');
var LOCAL_HOST = 'pacelet-pilot.invalid';
var EDGE_HOST = 'pacelet-auth-pilot.invalid';

function createTransport(options) {
  if (!options || !options.accessId || !options.accessSecret) return null;
  var host = options.host === undefined ? LOCAL_HOST : options.host;
  if (host !== LOCAL_HOST && host !== EDGE_HOST) return null;
  return transport(options, host, function(xhr) {
    xhr.setRequestHeader('CF-Access-Client-Id', options.accessId);
    xhr.setRequestHeader('CF-Access-Client-Secret', options.accessSecret);
  }, PATHS);
}

function createDirectTransport(options) {
  return direct(options, PATHS);
}

// Local Phase 3A only. Never send a batch to the single-histogram service.
function createBatchTransport(options) {
  return direct(options, routes('v3'));
}

function direct(options, paths) {
  if (!options || (options.host !== undefined && options.host !== LOCAL_HOST) ||
      typeof options.credential !== 'string' || !/^[0-9a-f]{64}$/.test(options.credential) ||
      options.credential === options.reportKey) return null;
  return transport(options, LOCAL_HOST, function(xhr) {
    xhr.setRequestHeader('Authorization', 'Bearer ' + options.credential);
    xhr.setRequestHeader('X-Pacelet-Release', options.cohort);
  }, paths);
}

module.exports = {createTransport:createTransport, createDirectTransport:createDirectTransport,
  createBatchTransport:createBatchTransport};
