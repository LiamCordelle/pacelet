var jsSHA = require('jssha/sha256');

function transport(options, host, authenticate, paths) {
  if (typeof options.reportKey !== 'string' || !/^[0-9a-f]{64}$/.test(options.reportKey) ||
      typeof options.cohort !== 'string' || !/^[a-z0-9-]{1,32}$/.test(options.cohort)) return null;
  return function send(body, permitted, done) {
    var current;
    var closed = false;
    function finish(status) {
      if (closed) return;
      closed = true;
      done(status);
    }
    function post(path, challenge) {
      if (closed || !permitted()) { finish(0); return; }
      try {
        var xhr = current = new options.XMLHttpRequest();
        var url = 'https://' + host + path;
        xhr.open('POST', url, true);
        xhr.timeout = 8000;
        authenticate(xhr);
        if (challenge) {
          var signer = new jsSHA('SHA-256','TEXT',{hmacKey:{value:options.reportKey,format:'HEX'}});
          signer.update([paths.domain, host, 'POST', path, challenge, body].join('\n'));
          xhr.setRequestHeader('Content-Type','application/json');
          xhr.setRequestHeader(paths.challengeHeader,challenge);
          xhr.setRequestHeader(paths.macHeader,signer.getHash('HEX'));
        }
        xhr.onerror = xhr.ontimeout = xhr.onabort = function() {
          if (current === xhr) finish(0);
        };
        xhr.onload = function() {
          if (closed || current !== xhr) return;
          if (xhr.responseURL && xhr.responseURL !== url) { finish(403); return; }
          // Only the signed submission can acknowledge delivery with 204.
          if (challenge) { finish(xhr.status); return; }
          if (xhr.status !== 200) { finish(xhr.status === 204 ? 0 : xhr.status); return; }
          var value = xhr.responseText;
          if (!/^[a-z0-9-]{1,32}\.\d{8}\.[0-9a-f]{32}\.[0-9a-f]{64}$/.test(value) ||
              value.split('.')[0] !== options.cohort) { finish(403); return; }
          post(paths.report,value);
        };
        xhr.send(challenge ? body : null);
      } catch (ignored) { finish(0); }
    }
    post(paths.challenge);
    return {abort:function() {
      closed = true;
      if (current) current.abort();
    }};
  };
}

module.exports = transport;
