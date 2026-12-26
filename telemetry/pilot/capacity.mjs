// Deterministic virtual clock. No network, files, identifiers or live data.
import telemetry from '../../src/pkjs/telemetry.js';
import delivery from '../../src/pkjs/telemetry_delivery.js';
import reduced from './reduced.cjs';
import {pathToFileURL} from 'node:url';

function generator(seed) {
  let n=seed;
  return ()=>{ n=(Math.imul(n,1664525)+1013904223)>>>0; return n/4294967296; };
}

export function simulate({mode,random=generator(1),runs=1,gap=3600000,extra=false,
  lifetime=120000,latency=200,withdraw=false,zero=false,sport='running'}) {
  let time=0, state, calls=0, consent=true;
  const received=[], tasks=new Map();
  function schedule(fn,ms) {
    tasks.set(fn,time+ms);
    return fn;
  }
  function advance(target) {
    while (tasks.size) {
      const [fn,at]=[...tasks].sort((a,b)=>a[1]-b[1])[0];
      if (at>target) break;
      time=at;
      tasks.delete(fn);
      fn();
    }
    time=target;
  }
  // Model one challenge and one signed report with equal round-trip latency.
  // A counted delivery here means both replies arrived before shutdown.
  function transport(body,permitted,finish) {
    calls++;
    let task=schedule(()=>{
      if (!permitted()) return;
      calls++;
      task=schedule(()=>{
        received.push({at:time,...JSON.parse(body)});
        finish(204);
      },latency);
    },latency);
    return {abort(){tasks.delete(task);}};
  }
  const options={mode,enabled:true,canSend:()=>consent,random,nowMs:()=>time,transport,
    setTimeoutFn:schedule,clearTimeoutFn:fn=>tasks.delete(fn)};
  const sender=mode==='baseline'?delivery.createDelivery(options):reduced.create(options);
  if (!sender) throw Error('Unknown mode');
  const engine=telemetry.createTelemetry({
    delivery:sender,nowMs:()=>Date.UTC(2026,0,5)+time,
    store:{getUsageChoice:()=>2,getUsageCounters:()=>state,setUsageCounters:v=>{state=v;return true;}}
  });
  if (extra) {
    engine.settings(1,true,true,true,'ios');
    engine.settings(2,false,false,false,'android');
    engine.acquisition('start');
    advance(6000);
    engine.acquisition('locked');
    advance(30000);
  }
  for (let i=0;i<runs;i++) {
    if (i) advance(time+gap);
    engine.start();
    if (extra) engine.feature('route');
    engine.finish(true,sport,zero?0:5000,1425,1425,0,0,0);
  }
  if (withdraw) {consent=false;engine.reset();}
  advance(time+lifetime);
  return {calls,received};
}

export function compare(n=1000) {
  const rows=[];
  for (const mode of ['baseline','usage','sample','detail']) {
    const row={mode};
    for(const [scenario,settings] of Object.entries({
      first:{},withSettingsAndGPS:{extra:true},threeSameWeek:{runs:3},twoQueued:{runs:2,gap:0}
    })) row[scenario]=simulate({mode,...settings}).calls;
    const random=generator(8312);
    const trials=Array.from({length:n},()=>simulate({mode,random}).received);
    const expected=trials.flat().length;
    for (const seconds of [2,5,10,30,60]) {
      const delivered=trials.flat().filter(r=>r.at<=seconds*1000).length;
      row[seconds+'s']=(100*delivered/expected).toFixed(1)+'%';
    }
    rows.push(row);
  }
  return rows;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log('HTTP calls with time to finish, then fraction of selected reports acknowledged by exit');
  console.table(compare());
}
