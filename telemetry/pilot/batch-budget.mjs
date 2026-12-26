import assert from 'node:assert/strict';
import {examples,previewSession} from './batches.mjs';
import {metricNames} from '../src/validation.js';
import {validBatch,derive} from '../src/batch.js';

const metrics=new Set();
function measure(report){
  assert.ok(validBatch(report));
  const entries=report.counters.length;
  report.counters.forEach(row=>metrics.add(row.metric));
  return {entries,bytes:Buffer.byteLength(JSON.stringify(report)),
    logicalWrites:entries+derive(report.counters).length+3};
}
const results={};
for (const [name,value] of Object.entries(examples())) results[name]=measure(value);
const f=previewSession(),u=f.usage;
for(let i=0;i<100;i++){
  u.ready();
  if(i===0) {
    u.outcome('recovery','offered');
    u.outcome('strava','uploaded');
  }
  u.start();
  u.signals(1|16|128);
  u.finish(true,['running','cycling','walking'][i%3],5000,1500,1510,1,0,0);
  f.tick();
  measure(JSON.parse(f.bodies[i]));
  f.advance(i%4===0?0:86400000);
}
assert.deepEqual(metrics,new Set(metricNames));
console.table(results);
console.log(metrics.size+' metrics covered across fixtures and 100 saves spanning UTC days, weeks and months.');
