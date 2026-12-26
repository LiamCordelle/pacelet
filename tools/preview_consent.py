"""Test Phase 5 consent in a temporary Pacelet Dev. No external sender."""
import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REVIEW = ROOT/'docs/telemetry-review'
RENDERER = ROOT.parent/'pebble-watchface-agent-skill/watchface-lab/renderer'


def replace(path, changes):
    source = path.read_text()
    for old, new in changes:
        if source.count(old) != 1:
            raise ValueError('Review copy no longer matches ' + str(path) + ' at ' + old)
        source = source.replace(old, new)
    path.write_text(source)


def prepare(project, settings_only=False, store=False):
    """Prepare only a fresh, isolated SDK project for both Dev checks."""
    project.mkdir(exist_ok=False)
    for name in ['resources', 'src', 'tools', 'docs/design/pulse-aperture/preview/src/c']:
        shutil.copytree(ROOT/name, project/name)
    shutil.copy(ROOT/'wscript', project)
    manifest = json.loads((ROOT/'package.json').read_text())
    if store and not settings_only:
        raise ValueError("Store checks require settings-only consent")
    if not store:
        manifest['pebble'].update(displayName='Pacelet Dev', uuid='6038A669-EDA3-429E-BF33-0398BCCC0659')
    (project/'package.json').write_text(json.dumps(manifest))
    shutil.copy(REVIEW/'PRIVACY.md', project/'PRIVACY.md')
    replace(project/'src/c/watch_services.c', [
        ('#define PACELET_SHARING_BUILD 0', '#define PACELET_SHARING_BUILD 1')
    ])
    replace(project/'src/pkjs/usage_scope.js', [('sharing: false', 'sharing: true')])
    replace(project/'src/c/watch_ui.c', [
        (r'Count exercise\nand app use on\nyour phone?', r'Send workout\nand app stats\nvia Cloudflare?'),
        (r'No heart rate or\nlocation data.', r'No heart rate or\nGPS locations.'),
        ('What we count', 'What we send'),
        (r'Rounded distance,\npace, speed, time,\npauses and habits.\nAlso app features,\nsettings, GPS lock\nand upload results.',
         r'After each saved\nactivity, we share\nrounded distance,\npace or speed,\nduration, habits and\napp usage statistics.'),
        ('What stays private', 'Your privacy'),
        (r'No heart rate, steps,\nhealth data, routes,\ncoordinates or other\nlocation data. No\naccount, watch or\nuser IDs.',
         r'No heart rate, steps,\nroutes, coordinates\nor user IDs. Cloudflare\nprocesses your IP.\nPacelet stores counts\nwithout your IP.'),
        (r'Local preview only.\nNo stats are sent.\nTo learn more or turn\nthis off, open Pacelet\nsettings in the Pebble\napp on your phone.',
         r'For the full list, or\nif you change your\nmind later, open\nPacelet settings in\nthe Pebble phone app\nunder Privacy.')
    ])
    replace(project/'src/pkjs/config_page.js', [
        ('Count exercise and app usage on this phone', 'Share workout and app statistics with Liam Cordelle to improve Pacelet'),
        ('Local preview only. No statistics are sent. Choosing Off clears the usage counters.',
         'After a save, Pacelet sends activity type, rounded distance, pace or speed, habits and app use together via Cloudflare. Cloudflare sees your IP address. Pacelet keeps counts without it. A later save or successful Strava upload can retry unsent statistics for seven days. Off clears pending statistics and stops sharing.'),
        ('Privacy policy and what we count', 'Privacy policy and what we send')
    ])

    if settings_only:
        # Scope 4 belongs to real sharing. Keep it when enabling invitations
        # later so a saved settings decision continues to apply.
        replace(project/'src/c/watch_services.c', [('#define USAGE_SCOPE 3', '#define USAGE_SCOPE 4')])
        replace(project/'src/pkjs/activity_store.js', [('sharing ? 3 : 2', 'sharing ? 4 : 2')])
        replace(project/'src/c/pacelet.h', [('#define PACELET_SETTINGS_ONLY 0', '#define PACELET_SETTINGS_ONLY 1')])
        replace(project/'src/pkjs/usage_scope.js', [('settingsOnly: false', 'settingsOnly: true')])
        replace(project/'src/pkjs/config_page.js', [
            ('Off · Ask me on my watch', 'Off (default)'),
            ('Choose Off to skip the watch invitation. Tap Save Settings below to apply changes.',
             'Choose an option and tap Save Settings.')
        ])
    else:
        # Only the older invitation prototype changes the reviewed settings-only notice.
        replace(project/'PRIVACY.md', [
            ('Notice updated 26 December 2026 · Applies to Pacelet 0.13.0 and later.',
             'Invitation prototype · Optional sharing'),
            ('To start sharing, choose an On option and tap Save Settings.',
             'Choose On and tap Save Settings, or answer Yes after a workout on your watch. Select More for details or No to decline. The prompting workout stays private.')
        ])

    subprocess.run(['node', 'tools/build_privacy.js'], cwd=project, check=True)


def preview(project, emulate):
    prepare(project)

    def run(*args):
        subprocess.run(args, cwd=project, check=True)

    run('pebble', 'build')
    run('python3', 'tools/render_watch.py', '--renderer', str(RENDERER))
    for image in (project/'screenshots').glob('usage-*.png'):
        shutil.copy(image, REVIEW)
    run('node', str(ROOT/'telemetry/packaging/consent.mjs'), str(REVIEW))
    if emulate:
        try:
            run('python3', 'tools/screenshot_emulator.py', '--all-screens', '--skip-build',
                '--output-dir', str(ROOT/'screenshots/emulator/consent'))
        finally:
            run('pebble', 'kill', '--force')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--emulator', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        preview(Path(temp)/'pebble-activity-tracker', args.emulator)
