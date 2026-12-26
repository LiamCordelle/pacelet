import assert from 'node:assert/strict';
import test from 'node:test';
import {simulate} from '../pilot/capacity.mjs';
import reduced from '../pilot/reduced.cjs';

test('usage counts the first save per UTC week and skips settings changes',()=>{
  const mode='usage';
  assert.equal(simulate({mode,runs:3,extra:true}).calls,2);
  assert.equal(simulate({mode,runs:2,gap:7*86400000}).calls,4);
  assert.equal(simulate({mode,withdraw:true}).calls,0);
  assert.equal(reduced.create({mode:'anything'}),null);
});

test('sample mode never combines pace and distance, and preserves bins',()=>{
  const mode='sample';
  for(const [random,sport,metric,bin] of [
    [0,'running','distance','5km'],[0.8,'running','pace','4:40-4:49/km'],
    [0.9,'cycling','speed','13kmh'],[0.7,'walking','pace','under_6:00/km']
  ]) {
    const {calls,received}=simulate({mode,random:()=>random,sport,extra:true});
    assert.equal(calls,2);
    assert.equal(received[0].metric,metric);
    assert.deepEqual(received[0].bins,{[bin]:1});
    assert.equal(received[0].activity,sport);
  }
  assert.equal(simulate({mode,zero:true,random:()=>0.8}).calls,0);
});

test('detail preserves separate bins and randomises order with a quiet interval',()=>{
  const mode='detail';
  for (const r of [0,0.99]) {
    const {calls,received}=simulate({mode,random:()=>r});
    assert.equal(calls,4);
    assert.deepEqual(received.map(x=>x.metric),r?['pace','distance']:['distance','pace']);
    assert.ok(received[1].at-received[0].at>=15000);
  }
  assert.equal(simulate({mode,lifetime:0}).calls,0);
  assert.equal(simulate({mode,lifetime:10000}).received.length,1);
  assert.equal(simulate({mode,withdraw:true}).calls,0);
});

test('coalescing respects four observations per exercise report and loses unsent increments on exit',()=>{
  const settings={mode:'detail',runs:5,gap:0,random:()=>0};
  const {calls,received}=simulate(settings);
  assert.equal(calls,8);
  for(const metric of ['distance','pace']) {
    assert.deepEqual(received.filter(r=>r.metric===metric).map(r=>Object.values(r.bins)[0]),[4,1]);
  }
  const cutoff=simulate({...settings,lifetime:1100});
  assert.equal(cutoff.calls,1);
  assert.deepEqual(cutoff.received,[]);
});
