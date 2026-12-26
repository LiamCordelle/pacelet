// Embed the public policy in Pebble settings without navigating away from the form.
var fs = require('fs');
var path = require('path');

function policyHtml() {
  var text = fs.readFileSync(path.join(__dirname, '../PRIVACY.md'), 'utf8');
  // The footer contains repository links only. Never load external content.
  var body = text.replace(/\r\n/g, '\n').split('\n---\n')[0];
  return body.trim().split(/\n\n+/).slice(1).map(function(block) {
    var tag = block.indexOf('## ') === 0 ? 'h3' : 'p';
    var content = block.replace(/^## /, '').replace(/\n/g, ' ')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return '<' + tag + '>' + content + '</' + tag + '>';
  }).join('\n');
}

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, '../src/pkjs/privacy.json'),
    JSON.stringify({html: policyHtml()}) + '\n');
}
module.exports = policyHtml;
