import {validBatch} from "../src/batch.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {examples,previewSession} from '../pilot/batches.mjs';
import phone from '../pilot/phone.cjs';
import {validReport} from '../src/validation.js';
import {createBatch} from '../../src/pkjs/telemetry_batch.js';
import {createBatchDelivery} from '../../src/pkjs/telemetry_delivery.js';

const save=(u, sport='running')=>{
  u.start();
  u.finish(true,sport,5230,1496,1536,1,0,0);
};
const metric=(body,name)=>body.counters.find(c=>c.metric===name);

test('review samples are reproducible, allowlisted and contain only schema 3 counters',()=>{
  const samples=examples();
  assert.deepEqual(samples,JSON.parse(readFileSync('../docs/telemetry-batches.json')));
  for(const [name,sample] of Object.entries(samples)) {
    assert.equal(sample.schema,3);
    assert.deepEqual(Object.keys(sample),['schema','counters']);
    assert.ok(sample.counters.length<=48 && Buffer.byteLength(JSON.stringify(sample))<=8192);
    for(const row of sample.counters) {
      const {bin,count,...keys}=row;
      assert.ok(validReport({schema:2,...keys,bins:{[bin]:count}}));
    }
    if(name==='usage') {
      assert.ok(!sample.counters.some(c=>c.activity || c.metric==='activity'));
      assert.equal(metric(sample,'connection').count,2);
    } else assert.equal(metric(sample,'activity').bin,name);
  }
  assert.equal(metric(samples.running,'distance').bin,'5km');
  assert.equal(metric(samples.running,'pace').bin,'4:40-4:49/km');
  assert.equal(metric(samples.walking,'pace').bin,'11:30-11:39/km');
  assert.equal(metric(samples.cycling,'speed').bin,'24kmh');
  assert.ok(!metric(samples.cycling,'pace'));
});

test('one challenge and one authenticated submission for a complete save, even with extra features',()=>{
  const calls=[];
  const key=randomBytes(32).toString('hex');
  class Mock {
    headers={};
    open(method,url){this.method=method;this.url=url;}
    setRequestHeader(k,v){this.headers[k]=v;}
    send(body){this.body=body;calls.push(this);}
  }
  const transport=phone.createBatchTransport({XMLHttpRequest:Mock,cohort:'fixture',
    credential:randomBytes(32).toString('hex'),reportKey:key});
  const {usage,tick,timers}=previewSession({transport});
  usage.settings(1,false,false,false,'android');
  usage.feature('history');
  assert.equal(timers.size,0);
  save(usage);
  assert.equal(calls.length,0);
  tick();
  const challenge='fixture.12345678.'+'0'.repeat(32)+'.'+'a'.repeat(64);
  assert.equal(calls[0].url,'https://pacelet-pilot.invalid/v3/challenge');
  assert.equal(calls[0].body,null);
  Object.assign(calls[0],{status:200,responseText:challenge}).onload();
  const r=calls[1];
  assert.equal(r.url,'https://pacelet-pilot.invalid/v3/report');
  const msg=['pacelet-v3','pacelet-pilot.invalid','POST','/v3/report',challenge,r.body].join('\n');
  assert.equal(r.headers['X-Pacelet-MAC'],createHmac('sha256',Buffer.from(key,'hex')).update(msg).digest('hex'));
  assert.equal(JSON.parse(r.body).counters.length,25);
  Object.assign(r,{status:204}).onload();
  assert.equal(calls.length,2);
  assert.equal(timers.size,0);
});

test('two rapid saves stay independent and a late outcome waits for the next checkpoint',()=>{
  const f=previewSession();
  save(f.usage);
  f.usage.outcome('strava','uploaded');
  save(f.usage,'walking');
  f.tick();f.tick();
  const [a,b]=f.bodies.map(body=>JSON.parse(body));
  assert.equal(metric(a,'activity').bin,'running');
  assert.equal(metric(b,'activity').bin,'walking');
  assert.ok(!metric(a,'strava'));
  assert.equal(metric(b,'strava').bin,'uploaded');
  assert.ok(!metric(b,'weekly_active'));
  assert.equal(f.timers.size,0);
});

test('fresh permission is required at start, enqueue and send, including after withdrawal',()=>{
  assert.equal(createBatchDelivery({enabled:true,transport(){}}),null);
  let consent=false;
  const f=previewSession({canSend:()=>consent});
  f.usage.feature('history');
  f.usage.start();
  consent=true;
  f.usage.finish(true,'running',5000,1400,1400,0,0,0);
  assert.equal(f.timers.size,0);
  save(f.usage);
  consent=false;
  f.tick();
  assert.equal(f.bodies.length,0);
  consent=true;
  f.usage.start();
  f.delivery.flushUsage();
  f.usage.finish(true,'walking',2000,1200,1200,0,0,0);
  f.tick();
  const body=JSON.parse(f.bodies[0]);
  assert.ok(!metric(body,'feature'));
  assert.equal(metric(body,'activity').bin,'walking');
  save(f.usage);
  f.usage.reset();
  assert.equal(f.timers.size,0);
});

test('malformed, private, inconsistent and excessive counters discard the whole batch',()=>{
  for (const args of [['hr',130],['gps','51.1,-0.1'],['feature','user-id'],['feature',{value:'route'}],
    ['distance','5km','walking'],['distance','6km','running'],['activity','running'],['speed','20kmh','running']]) {
    const f=previewSession();
    f.delivery.increment(...args);
    save(f.usage);
    assert.equal(f.timers.size,0);
    save(f.usage);
    f.tick();
    assert.equal(f.bodies.length,1);
  }
  const batch=createBatch();
  for(let i=0;i<65;i++) batch.increment('connection','reconnected');
  assert.equal(batch.take(false),null);
  for(let i=1;i<=31;i++) batch.increment('monthly_days',i);
  for(let i=1;i<=18;i++) batch.increment('monthly_activities',i);
  assert.equal(batch.take(false),null);
});

test('schema 3 inherits bounded backlog, abort and uncertain-write protection',()=>{
  const pending=[];
  const f=previewSession({transport:(body,permitted,done)=>{
    const request={body,permitted,done,abort(){this.aborted=true;}};
    pending.push(request);
    return request;
  }});
  for(let i=0;i<6;i++) save(f.usage);
  f.tick();
  pending[0].done(503);
  assert.deepEqual([...f.timers.values()],[60000]);
  f.tick();
  assert.notEqual(pending[1].body,pending[0].body);
  for(let i=1;i<3;i++){pending[i].done(204);f.tick();}
  assert.equal(pending.length,4);
  f.usage.reset();
  assert.ok(pending[3].aborted);
  assert.equal(pending[3].permitted(),false);
  assert.equal(f.timers.size,0);
});

test('a busy week and month rollover keeps prior sports totals distinct from the new workout',()=>{
  const f=previewSession(), u=f.usage;
  for (const type of ['cycling','running','walking']) {
    save(u,type);
    f.tick();
  }
  f.advance(31*86400000);
  u.ready();
  u.settings(1,true,true,true,'ios');
  u.acquisition('start');
  f.advance(7000);
  u.acquisition('locked');
  u.feature('history');
  u.start();
  u.feature('route');
  u.signals(1|2|4|8|16|128);
  u.finish(true,'running',5230,1496,1536,1,0,0);
  f.tick();
  const {counters}=JSON.parse(f.bodies.at(-1));
  assert.ok(validBatch(JSON.parse(f.bodies.at(-1))));
  assert.equal(counters.length,44);
  assert.equal(counters.filter(c=>c.metric==='weekly_km').length,3);
  assert.deepEqual(counters.filter(c=>c.metric==='distance').map(c=>c.activity),['running']);
  assert.equal(f.timers.size,0);
});

test('withdrawal while waiting for a challenge prevents the second request',()=>{
  let consent=true;
  const calls=[];
  class Mock {
    open() {}
    setRequestHeader() {}
    send() {calls.push(this);}
    abort() {this.aborted=true;}
  }
  const transport=phone.createBatchTransport({XMLHttpRequest:Mock,cohort:'fixture',
    credential:randomBytes(32).toString('hex'),reportKey:randomBytes(32).toString('hex')});
  const f=previewSession({transport,canSend:()=>consent});
  save(f.usage);
  f.tick();
  consent=false;
  Object.assign(calls[0],{status:200,responseText:'fixture.12345678.'+'0'.repeat(32)+'.'+'a'.repeat(64)}).onload();
  assert.equal(calls.length,1);
  assert.ok(calls[0].aborted);
  assert.equal(f.timers.size,0);
});

test('phone and Worker enforce 128 total increments even across separate bins',()=>{
  for(const n of [128,129]){
    const b=createBatch();
    for(let i=0;i<n;i++) b.increment('gps',['failed','locked','cancelled'][i%3]);
    const body=b.take(false);
    assert.equal(Boolean(body),n===128);
    if(body) assert.ok(validBatch(JSON.parse(body)));
  }
});

test('preview calendar and pre-consent saves cannot contribute to a batch',()=>{
  let consent=false;
  const f=previewSession({canSend:()=>consent});
  const preview={schema:2,lastDay:1,today:3};
  f.store.setUsageCounters(preview);
  save(f.usage,'cycling');
  f.advance(35*86400000);
  consent=true;
  f.usage.ready();
  save(f.usage,'running');
  f.tick();
  const first=JSON.parse(f.bodies[0]);
  assert.equal(metric(first,'first_sport').bin,'running');
  assert.ok(!metric(first,'activities_per_day') && !metric(first,'weekly_km'));
  assert.deepEqual(f.store.getUsageCounters(),preview);
  f.usage.reset();
  save(f.usage,'walking');
  f.tick();
  assert.equal(metric(JSON.parse(f.bodies[1]),'first_sport').bin,'walking');
});
