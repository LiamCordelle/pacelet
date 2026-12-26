"""Build inputs for a simulation-only Pacelet Dev, never the store app."""
import json
import shutil
import sys
from pathlib import Path
from preview_consent import prepare, replace, ROOT


def simulation(project):
    prepare(project)
    manifest = project/'package.json'
    data = json.loads(manifest.read_text())
    data['pebble']['capabilities'] = ['configurable']
    manifest.write_text(json.dumps(data))
    js = project/'src/pkjs'
    c = project/'src/c'
    shutil.copy(ROOT/'telemetry/packaging/simulation.cjs', js/'simulation.js')
    index = js/'index.js'
    source = index.read_text()
    start = source.index('var strava = StravaService.createStravaService(')
    end = source.index('function anyUploadPending()', start)
    index.write_text(source[:start] + 'var strava = simulation.strava;\n\n' + source[end:])
    replace(index, [
        ('var store = ActivityStore', "var simulation = require('./simulation');\nvar store = ActivityStore"),
        ('storage: localStorage,', 'storage: simulation.storage(localStorage),'),
        ('geolocation: navigator.geolocation,', 'geolocation: simulation.geolocation,'),
        ('function handleAppMessage(payload) {',
         'function handleAppMessage(payload) {\n  delete payload.HR_BPM; delete payload.HR_BPM_BATCH;'),
        ('finishedActivity = tracker.finishActivity(gps.getLatestPosition());',
         'finishedActivity = simulation.complete(tracker.finishActivity(null));')
    ])
    replace(js/'config_page.js', [
        ('<h1>Pacelet</h1>', '<h1>Pacelet Dev simulation</h1>'),
        ('fieldset{min-width:', 'fieldset:not(:first-of-type){display:none}fieldset{min-width:')
    ])
    replace(c/'watch_services.c', [
        (f'#define {key}_KEY {i}', f'#define {key}_KEY {100+i}')
        for i, key in enumerate(['SETTINGS', 'ACTIVITY_STATE', 'ACTIVITY_PAUSES',
                                 'METRICS', 'USAGE_CHOICE'], 1)
    ])
    for path in [c/'main.c', c/'activity_controller.c']:
        path.write_text(path.read_text().replace('#if defined(PBL_HEALTH)', '#if 0'))
    replace(c/'main.c', [('static void health_event_handler', 'static void __attribute__((unused)) health_event_handler')])
    tick = 'void activity_controller_handle_tick(void) {'
    replace(c/'activity_controller.c', [(tick, tick + """
  if (g_pacelet.activity_state == ActivityStateActive && !g_pacelet.pending_command &&
      g_pacelet.activity_id[0] && pacelet_elapsed_s() >= 5) {
    g_pacelet.page = PageDashboard;
    pause_activity();
    show_finish_confirmation();
  }""")])
    ui = c/'watch_ui.c'
    detail, = [line for line in ui.read_text().splitlines() if 'need 25 m' in line]
    live = 'static void live(GContext*c,const WatchView*v,bool recap) {'
    replace(ui, [
        ('"Walking","Running","Cycling","History"', '"Walk 3 km","Run 5 km","Ride 20 km","History"'),
        ('HOLD SELECT FOR HELP', 'SIMULATED WORKOUTS'),
        ('PB_LABEL(c,mode,7,1', 'mode="SIM";PB_LABEL(c,mode,7,1'),
        (detail, '  const char*detail="Simulated / No GPS";'),
        ('NO ZONE DATA', 'SIMULATED ACTIVITY'),
        ('Finish activity?', 'Save test?'),
        ('Save this activity.', r'Simulated activity.\nNo Strava upload.'),
        (live, live + """
  if (!recap) {
    bool paused=v->model.activity_state==ActivityStatePaused;
    const char *workouts[]={"3 km / 30:00","5 km / 23:45","20 km / 50:00"};
    pb_fill(c,0,22,180,206,PB_SAND,0);
    pb_text(c,paused?"Paused":"Simulating",FONT_KEY_GOTHIC_28_BOLD,8,44,164,36,PB_INK,GTextAlignmentCenter);
    pb_text(c,workouts[v->model.activity_type],FONT_KEY_GOTHIC_24_BOLD,8,86,164,32,PB_INK,GTextAlignmentCenter);
    pb_fill(c,15,140,150,6,PB_RULE,0);
    pb_fill(c,15,140,v->elapsed>=5?150:30*v->elapsed,6,PB_INK,0);
    PB_LABEL(c,paused?"SELECT TO FINISH":"UP TO PAUSE",8,180,164,PB_MUTED);
    return;
  }""")
    ])


if __name__ == '__main__':
    simulation(Path(sys.argv[1]))
