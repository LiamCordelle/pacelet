"""Emery-only test bridge. Only loaded by the telemetry emulator harness."""
import importlib.machinery
import json
import os
from pathlib import Path
import sys
import time

DEV = '6038a669-eda3-429e-bf33-0398bccc0659'


def mark(event):
    with (root/'events').open('a') as out:
        print(event, file=out)


def patch_xhr(module):
    import gevent
    original = module.XHRWorker._do

    def local(self, spec):
        if str(self.runtime.pbw.uuid).lower() != DEV:
            return original(self, spec)
        if not spec['url'].startswith(os.environ['PACELET_TEST_ORIGIN'] + '/'):
            mark('unexpected-network')
            return {'error': True, 'status': 0}
        # Keep the JS XHR implementation and its asynchronous greenlet. Only
        # replace the actual network operation with a private file mailbox.
        name = str(time.monotonic_ns())
        temp = root/(name+'.tmp')
        temp.write_text(json.dumps(spec))
        temp.rename(root/(name+'.request'))
        reply = root/(name+'.reply')
        until = time.monotonic() + spec['timeout']/1000
        while not reply.exists():
            if time.monotonic() >= until:
                mark('timeout')
                return {'error': True, 'timeout': True, 'status': 0}
            gevent.sleep(0.03)
        return json.loads(reply.read_text())

    module.XHRWorker._do = local


def patch_pebble(module):
    import gevent
    from urllib.parse import quote
    original_ready = module.Pebble._ready
    original_send = module.Pebble.sendAppMessage
    original_shutdown = module.Pebble._shutdown

    def settings(api):
        while True:
            gevent.sleep(0.05)
            for option in (1, 2):
                flag = root/('choice'+str(option))
                if flag.exists():
                    flag.unlink()
                    response = quote(json.dumps({'sharingChoice': option}))
                    api.runtime.enqueue(api._handle_config_response, response)

    def ready(self):
        original_ready(self)
        if str(self.uuid).lower() == DEV:
            self.runtime.group.spawn(settings, self)
            mark('ready')

    def send(self, message, success=None, failure=None):
        if str(self.uuid).lower() == DEV:
            values = module.from_js(message)
            if 'SUMMARY_POINTS' in values:
                mark('saved '+str(values['SUMMARY_DISTANCE_M']))
            if 'SHARING_CHOICE' in values:
                mark('choice '+str(values['SHARING_CHOICE']))
        return original_send(self, message, success, failure)

    def shutdown(self):
        if str(self.uuid).lower() == DEV:
            mark('shutdown')
        return original_shutdown(self)

    module.Pebble._ready = ready
    module.Pebble.sendAppMessage = send
    module.Pebble._shutdown = shutdown


class BridgeFinder:
    def find_spec(self, fullname, path, target=None):
        patch = {'pypkjs.javascript.xhr': patch_xhr,
                 'pypkjs.javascript.pebble': patch_pebble}.get(fullname)
        if not patch:
            return None
        spec = importlib.machinery.PathFinder.find_spec(fullname, path)
        execute = spec.loader.exec_module

        def load(module):
            execute(module)
            patch(module)

        spec.loader.exec_module = load
        return spec


if os.environ.get('PACELET_TEST_MAILBOX'):
    root = Path(os.environ['PACELET_TEST_MAILBOX'])
    sys.meta_path.insert(0, BridgeFinder())
