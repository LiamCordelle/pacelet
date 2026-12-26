// Deterministic, fictional usage. Only aggregate bin counts survive this generator.
import Store from '../../src/pkjs/activity_store.js';
import Telemetry from '../../src/pkjs/telemetry.js';
import { derive } from '../src/batch.js';
import { periodFor } from '../src/counters.js';

export function generate() {
  let seed = 88423;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const pick = items => items[Math.floor(random() * items.length)];
  const normal = () => random() + random() + random() + random() - 2;
  const result = {};
  const participation = [42,49,55,67,77,84,79,95,109,104,122,131,
    150,158,186,178,206,239,214,254,282,266,303,342];
  const distances = {
    running: [3,4,5,5,5,5,6,7,8,10,10,10,12,15,18,21,26,42],
    walking: [0.5,1,1,2,2,2,3,3,4,4,5,5,6,8,10,12],
    cycling: [4,6,8,10,12,15,18,20,22,25,30,35,40,50,55,70,80,100]
  };
  let time;
  const sports = Object.keys(distances);
  for (let person = 0; person < 390; person++) {
    const memory = new Map();
    const store = Store.createActivityStore({storage: {
      getItem: key => memory.get(key) ?? null, setItem: (k,v) => memory.set(k, v)
    }});
    store.setUsageChoice(2);
    const main = pick(['running','running','running','running','running','walking','walking','walking','cycling','cycling']);
    const frequency = pick([1,2,2,3,4,5,6,7,9,11,15,22]);
    const fitness = normal();
    const strava = random() < 0.56;
    const connected = strava && random() < 0.82;
    const auto = connected && random() < 0.78;
    const os = random() < 0.58 ? 'android' : 'ios';
    const motion = pick([0,0,0,0,0,0,1,1,1,2]);
    for (const [m, audience] of participation.entries()) {
      if (person >= audience * 1.12 || random() < 0.12) continue;
      const days = new Date(Date.UTC(2025, m + 1, 0)).getUTCDate();
      const weekend = Array.from({length: days}, (_, i) => i + 1)
        .filter(d => [0,6].includes(new Date(Date.UTC(2025,m,d)).getUTCDay()));
      const count = Math.max(1, Math.round(frequency * (1 + normal()*0.38)));
      const dates = Array.from({length: count}, () =>
        random() < 0.21 ? pick(weekend) : 1 + Math.floor(random()*days)).sort((a,b) => a-b);
      for (const day of dates) {
        time = Date.UTC(2025,m,day,12);
        const u = Telemetry.createTelemetry({store, nowMs: () => time});
        u.ready();
        u.settings(motion, strava, connected, auto, os);
        const type = random() < 0.78 ? main : pick(sports);
        const km = Math.max(0.25, pick(distances[type]) * (1 + normal()*0.095));
        const secondsPerKm = type === 'cycling' ? 3600 / Math.max(7, 23 + 4*fitness + normal()*6) :
          type === 'running' ? 334 - fitness*49 + normal()*66 : 731 - fitness*81 + normal()*130;
        const moving = Math.round(secondsPerKm * km);
        const pauses = random() < 0.46 ? 0 : Math.ceil(random()*Math.min(12, km/2));
        if (random() < 0.055) {
          u.acquisition('start');
          u.acquisition(random() < 0.64 ? 'failed' : 'cancelled');
        }
        u.acquisition('start');
        time += 1300 + Math.round(Math.pow(random(), 4)*27000 + (random() < 0.05 ? 50000 : 0));
        u.acquisition('locked');
        u.start();
        if (random() < 0.6) u.signals(1 | pick([16,32,32,64]));
        if (random() < 0.29) { u.feature('route'); u.signals(pick([128,256,512])); }
        if (random() < 0.33) {
          u.feature('history');
          if (random() < 0.7) u.signals(2);
          if (random() < 0.23) u.outcome('tcx', random() < 0.97 ? 'prepared' : 'failed');
        }
        if (random() < 0.08) u.signals(4);
        if (random() < 0.06) u.signals(8);
        if (random() < 0.024) {
          u.outcome('recovery','offered');
          u.outcome('recovery',pick(['resumed','resumed','saved','discarded']));
        }
        const gaps = random() < 0.89 ? 0 : pick([1,1,1,2]);
        if (random() < 0.01) u.finish(false);
        u.finish(true, type, Math.round(km*1000), moving, moving + Math.round(pauses*(30+random()*150)),
          pauses, gaps, random() < 0.9 ? gaps : 0);
        if (auto) {
          u.outcome('strava','uploading');
          const status = random() < 0.957 ? 'uploaded' : pick(['failed','failed','unconfirmed']);
          u.outcome('strava',status);
          if (status === 'failed' && random() < 0.6) u.outcome('strava','retry');
        }
        const rows=u.snapshot();
        const cells=derive(rows.map(r=>({metric:r.metric,bin:Object.keys(r.bins)[0]})));
        for (const c of cells) rows.push({metric:c.metric,activity:c.activity,bins:{[c.bin]:1}});
        for (const {metric, activity = '', bins} of rows) {
          const period = periodFor(metric,time);
          const table = result[metric] ??= {};
          const group = (table[period] ??= {})[activity] ??= {};
          for (const [bin,n] of Object.entries(bins)) group[bin] = (group[bin] ?? 0) + n;
        }
      }
    }
  }
  return result;
}
