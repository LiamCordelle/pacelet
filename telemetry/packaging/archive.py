"""Inspect a freshly built PBW, remove source maps and verify the result."""
from pathlib import Path
from uuid import UUID
from zipfile import ZipFile
import json
import sys

source, destination, name, uuid, sender = sys.argv[1:]
with ZipFile(source) as original, ZipFile(destination, 'w') as output:
    for member in original.infolist():
        data = original.read(member)
        # Stream the original uncompressed bytes to the parent's leak check.
        sys.stdout.buffer.write(data)
        if member.filename.endswith('.map'):
            continue
        if member.filename == 'pebble-js-app.js':
            data = data.removesuffix(b'//# sourceMappingURL=pebble-js-app.js.map')
            if b'sourceMappingURL' in data:
                raise ValueError('Unexpected source map')
        output.writestr(member, data)
    if name == 'Pacelet Dev' or sender == 'true':
        notices = [Path('node_modules', package, 'LICENSE').read_text()
                   for package in ['tweetnacl', 'base64-js', 'jssha']]
        notices.append(Path('node_modules/jssha/dist/sha256.js').read_text().split('*/')[0] + '*/')
        output.writestr('telemetry-notices.txt', '\n\n'.join(notices))

with ZipFile(destination) as result:
    info = json.loads(result.read('appinfo.json'))
    if info['displayName'] != name or UUID(info['uuid']) != UUID(uuid):
        raise ValueError('Unexpected app identity')
    if UUID(uuid).bytes not in result.read('emery/pebble-app.bin'):
        raise ValueError('Unexpected watch binary identity')
    if result.testzip() or any(path.endswith('.map') for path in result.namelist()):
        raise ValueError('Invalid archive')
    for path in result.namelist():
        sys.stdout.buffer.write(result.read(path))
