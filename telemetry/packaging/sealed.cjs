// Loaded only by isolated builds. No network or storage dependencies.
function valid(config, device) {
  function matches(value, pattern) {
    return typeof value === 'string' && pattern.test(value);
  }
  return config && Object.keys(config).length === 6 &&
    matches(config.host, device === 'release' ? /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/ :
      device ? /^p-[0-9a-f]{24}\.[a-z0-9-]+\.workers\.dev$/ : /^p-[0-9a-f]{24}\.invalid$/) &&
    matches(config.challenge, /^\/[0-9a-f]{24}$/) &&
    matches(config.report, /^\/[0-9a-f]{24}$/) && config.challenge !== config.report &&
    matches(config.cohort, device === 'release' ? /^rel-[0-9a-f]{24}$/ : /^dev-[0-9a-f]{24}$/) &&
    matches(config.credential, /^[0-9a-f]{64}$/) &&
    matches(config.reportKey, /^[0-9a-f]{64}$/) && config.credential !== config.reportKey;
}

function sealed(read, device) {
  return function send(body, permitted, done, XHR) {
    if (!XHR && typeof XMLHttpRequest === 'function') { XHR = XMLHttpRequest; }
    if (!permitted() || typeof XHR !== 'function') { done(0); return; }
    var transport;
    var plain;
    var config, wire, key;
    try {
      var base64 = require('base64-js');
      var box = require('tweetnacl/nacl').secretbox;
      transport = require('../pilot/report.cjs');
      var fields = read();
      key = base64.toByteArray(fields[0]);
      plain = box.open(base64.toByteArray(fields[2]), base64.toByteArray(fields[1]), key);
      if (!plain || plain.length > 1024) throw Error();
      var decoded = JSON.parse(String.fromCharCode.apply(null, plain));
      if (!Array.isArray(decoded) || decoded.length !== 7) throw Error();
      config = {host: decoded[0], challenge: decoded[1], report: decoded[2],
        cohort: decoded[3], credential: decoded[4], reportKey: decoded[5]};
      wire = decoded[6];
      if (!valid(config, device) || !Array.isArray(wire) || wire.length !== 4) throw Error();
    } catch (error) {
      done(0);
      return;
    } finally {
      if (key) { for (var j = 0; j < key.length; j++) key[j] = 0; }
      if (plain) {
        for (var i = 0; i < plain.length; i++) plain[i] = 0;
      }
    }
    var sender = transport({cohort:config.cohort,reportKey:config.reportKey,XMLHttpRequest:XHR},
      config.host, function(xhr) {
        xhr.setRequestHeader('Authorization', 'Bearer ' + config.credential);
        xhr.setRequestHeader(wire[0], config.cohort);
      }, {domain:wire[1],challengeHeader:wire[2],macHeader:wire[3],
        challenge:config.challenge,report:config.report});
    return sender(body, permitted, done);
  };
}

module.exports = {valid:valid, sealed:sealed};
