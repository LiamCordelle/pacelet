// Fictional inputs and memory-only delivery. No user storage or network.
import {pathToFileURL} from 'node:url';
import {createActivityStore} from '../../src/pkjs/activity_store.js';
import {createTelemetry} from '../../src/pkjs/telemetry.js';
import {createBatchDelivery} from '../../src/pkjs/telemetry_delivery.js';

export function previewSession(options={}) {
  const memory = new Map(), timers = new Map(), bodies = [];
  const store = createActivityStore({storage:{
    getItem:key=>memory.get(key) ?? null,
    setItem:(key,value)=>memory.set(key,String(value)),
    removeItem:key=>memory.delete(key)
  }});
  store.setUsageChoice(2);
  let clock = Date.UTC(2026,0,5,10);
  const delivery = createBatchDelivery({
    enabled:true,canSend:options.canSend || (()=>true),
    transport:options.transport || ((body,permitted,done)=>{
      if (permitted()) bodies.push(body);
      done(204);
    }),
    setTimeoutFn(fn,delay) { timers.set(fn,delay); return fn; },
    clearTimeoutFn(fn) { timers.delete(fn); }
  });
  const usage = createTelemetry({store,delivery,nowMs:()=>clock});
  function tick() {
    const [fn]=timers.keys();
    if (!fn) throw Error('No pending callback');
    timers.delete(fn);
    fn();
  }
  return {usage,delivery,bodies,timers,tick,advance:ms=>{clock+=ms;},store};
}

export function examples() {
  const output={};
  for (const kind of ['running','walking','cycling','usage']) {
    const {usage,delivery,advance,tick,bodies,timers}=previewSession();
    usage.ready();
    usage.settings(kind==='cycling'?1:0,false,false,false,kind==='walking'?'ios':'android');
    if (kind==='usage') {
      usage.feature('history');
      usage.feature('history_detail');
      usage.feature('button_guide');
      usage.signals(8);
      usage.signals(8);
      usage.outcome('tcx','prepared');
      delivery.flushUsage();
    } else {
      usage.acquisition('start');
      advance(8200);
      usage.acquisition('locked');
      usage.start();
      if (kind==='running') {
        usage.signals(1 | 16);
        usage.finish(true,kind,5230,1496,1536,1,0,0);
      } else if (kind==='walking') {
        usage.feature('route');
        usage.signals(256);
        usage.finish(true,kind,3640,2530,2650,2,1,1);
      } else {
        usage.finish(true,kind,32780,4850,4850,0,0,0);
      }
    }
    tick();
    if (bodies.length!==1 || timers.size) throw Error('Expected one completed batch');
    output[kind]=JSON.parse(bodies[0]);
  }
  return output;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(examples(),null,2));
}
