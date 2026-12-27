import test from 'node:test';
import assert from 'node:assert/strict';
import {createActivityStore} from '../../src/pkjs/activity_store.js';
import {createBatchDelivery} from '../../src/pkjs/telemetry_delivery.js';
import {createTelemetry} from '../../src/pkjs/telemetry.js';
import {validBatch} from '../src/batch.js';

const week=7*86400000;
function fixture(){
  let clock=Date.UTC(2026,0,5),full=false;
  const memory=new Map();
  const storage={
    getItem:k=>memory.get(k)??null,
    setItem(k,v){if(full)throw Error('full');memory.set(k,v);},
    removeItem:k=>memory.delete(k)
  };
  const store=createActivityStore({sharing:true,storage});
  store.setUsageChoice(2);
  const nowMs=()=>clock;
  function launch(){
    const tasks=new Map(),sent=[];
    const delivery=createBatchDelivery({
      enabled:true,submissionStore:store,nowMs,canSend:()=>store.getUsageChoice()===2,
      setTimeoutFn(fn,ms){tasks.set(fn,ms);return fn;},
      clearTimeoutFn(fn){tasks.delete(fn);},
      transport(body,allowed,done){
        assert.ok(allowed());
        sent.push({body,done});
        return {abort(){}};
      }
    });
    const usage=createTelemetry({store,periodStore:store,recoveryStore:store,delivery,nowMs});
    function save(key){
      usage.start(key);
      usage.finish(true,'running',5000,1425,1425,0,0,0,key);
    }
    function tick(delay=0){
      const next=[...tasks].find(([,ms])=>ms===delay);
      assert.ok(next,'expected timer '+delay);
      tasks.delete(next[0]);
      clock+=delay;
      next[0]();
    }
    return {usage,save,sent,tick,tasks};
  }
  return {store,storage,launch,advance:ms=>{clock+=ms;},fill:()=>{full=true;}};
}

test('ten recent saves at most, one oldest retry after restart and no workout keys on the wire',()=>{
  const f=fixture();
  for(let n=0;n<11;n++)f.launch().save('local-'+n);
  const list=f.store.getSubmissions();
  assert.equal(list.length,10);
  assert.equal(list.at(-1).key,'local-1');
  assert.equal(new Set(list.map(e=>JSON.parse(e.body).submission)).size,10);
  const phone=f.launch();
  assert.equal(phone.tasks.size,0);
  phone.save('local-11');
  phone.tick();
  assert.ok(validBatch(JSON.parse(phone.sent[0].body)));
  assert.ok(!phone.sent[0].body.includes('local-'));
  phone.sent[0].done(204);
  phone.tick();
  assert.equal(phone.sent[1].body,list.at(-2).body);
  phone.sent[1].done(204);
  assert.equal(phone.tasks.size,0);
  assert.equal(f.store.getSubmissions().filter(e=>e.status==='submitted'&&!e.body).length,2);
  assert.equal(f.store.getUsageCounters().lifetime,12);
});

test('Strava success prefers its own pending save and cannot enqueue it twice',()=>{
  const f=fixture();
  f.launch().save('older');
  f.launch().save('manual');
  const phone=f.launch();
  const expected=f.store.getSubmissions()[0].body;
  phone.usage.uploaded('manual');
  phone.tick();
  assert.equal(phone.sent[0].body,expected);
  phone.sent[0].done(204);
  assert.equal(phone.tasks.size,0);
  const next=f.launch();
  next.usage.uploaded('older');
  next.tick();
  next.usage.uploaded('older');
  next.sent[0].done(204);
  assert.equal(next.tasks.size,0);
});

test('expiry at seven days includes queued work and prunes payloads without sending',()=>{
  const f=fixture();
  const phone=f.launch();
  phone.save('one');
  f.advance(week);
  phone.tick();
  assert.equal(phone.sent.length,0);
  assert.deepEqual(f.store.getSubmissions(),[{key:'one',status:'expired'}]);
  phone.save('two');
  f.advance(week);
  assert.equal(f.launch().tasks.size,0);
  assert.ok(f.store.getSubmissions().every(e=>e.status==='expired'&&!e.body));
});

test('tampered counters and stale grants cannot become a retry',()=>{
  const f=fixture();
  f.launch().save('one');
  const entries=f.store.getSubmissions();
  const body=JSON.parse(entries[0].body);
  body.counters[0].extra='unapproved';
  entries[0].body=JSON.stringify(body);
  f.store.setSubmissions(entries);
  const phone=f.launch();
  phone.usage.uploaded('one');
  assert.equal(phone.tasks.size,0);
  phone.save('two');
  f.store.setUsageChoice(1);
  f.store.setUsageChoice(2);
  phone.tick();
  assert.equal(phone.sent.length,0);
  assert.deepEqual(f.store.getSubmissions(),[]);
});

test('failed persistence does not send an untracked workout or compact stored activities',()=>{
  const f=fixture();
  const phone=f.launch();
  f.fill();
  phone.save('one');
  assert.equal(phone.tasks.size,0);
  assert.deepEqual(f.store.getSubmissions(),[]);
});

test('history uses only allowed measurements and skips an existing live submission',()=>{
  const f=fixture(), phone=f.launch();
  phone.save('current');
  const calendar=f.store.getUsageCounters();
  const activity={id:'private-id',type:'running',summaryDistanceM:5200,movingTimeS:1482,
    avgHrBpm:143,points:[{lat:1}],hrSamples:[],startedAt:1234};
  f.store.saveActivity(activity);
  f.store.saveActivity({...activity,id:'current'});
  f.store.saveActivity({...activity,id:'bad',movingTimeS:-1});
  assert.equal(phone.usage.shareHistory(),true);
  assert.equal(phone.usage.shareHistory(),false);
  assert.deepEqual(f.store.getUsageCounters(),calendar);
  assert.equal(f.store.getSubmissions().length,2);
  phone.tick();
  phone.sent[0].done(204);
  phone.tick();
  const body=JSON.parse(phone.sent[1].body);
  assert.ok(validBatch(body));
  assert.deepEqual(body.counters,[
    {metric:'history_activity',bin:'running',count:1},
    {metric:'history_distance',bin:'5km',count:1,activity:'running'},
    {metric:'history_moving_duration',bin:'25min',count:1,activity:'running'},
    {metric:'history_pace',bin:'4:40-4:49/km',count:1,activity:'running'}
  ]);
  assert.equal(validBatch({...body,counters:body.counters.concat({metric:'weekday',bin:'sun',count:1})}),false);
  assert.equal(validBatch({...body,counters:body.counters.slice(1)}),false);
  phone.sent[1].done(0);
  const restart=f.launch();
  restart.usage.uploaded('private-id');
  restart.tick();
  assert.equal(restart.sent[0].body,phone.sent[1].body);
  f.store.setUsageChoice(1);
  restart.usage.reset();
  assert.deepEqual(f.store.getSubmissions(),[]);
  f.store.setUsageChoice(2);
  assert.equal(f.launch().usage.shareHistory(),false);
});

test('history stays private if queue storage fails',()=>{
  const f=fixture(), phone=f.launch();
  f.store.saveActivity({id:'walk',type:'walking',summaryDistanceM:1000,movingTimeS:600});
  f.fill();
  assert.equal(phone.usage.shareHistory(),false);
  assert.equal(f.store.historyUsed(),false);
  assert.equal(phone.tasks.size,0);
});

test('period and upload counts survive idle launches, overflow and withdrawal',()=>{
  const f=fixture();
  let u=f.launch().usage;
  for (const sport of ['running','cycling','walking']) {
    u.start(sport);
    u.finish(true,sport,5000,1500,1510,1,0,0,sport);
  }
  u.outcome('strava','uploaded');
  f.advance(week*5);
  f.launch().usage.ready();
  u=f.launch().usage;
  u.ready();
  u.settings(1,true,true,true,'android');
  u.acquisition('start');
  u.acquisition('locked');
  u.start('busy');
  u.feature('history');
  u.feature('route');
  u.outcome('tcx','prepared');
  for(let i=0;i<80;i++)u.signals(1023);
  f.store.recordRecovery('busy','resumed');
  u.finish(true,'running',5000,1500,1510,1,0,0,'busy');
  const report=JSON.parse(f.store.getSubmissions()[0].body);
  assert.ok(validBatch(report));
  for(const metric of ['activities_per_day','weekly_activities','monthly_activities',
    'pace','strava','recovery','gps_gaps','distance']) {
    assert.ok(report.counters.some(r=>r.metric===metric),metric);
  }
  assert.equal(report.counters.filter(r=>r.metric==='weekly_km').length,3);
  assert.equal(f.store.uploadCounts(),undefined);
  u.outcome('strava','uploaded');
  f.store.setUsageChoice(1);
  f.store.setUsageChoice(2);
  assert.equal(f.store.uploadCounts(),undefined);
});

test('failed outbox commit does not consume a period or an upload result',()=>{
  const f=fixture(), phone=f.launch();
  phone.save('first');
  phone.usage.outcome('strava','uploaded');
  f.advance(week*5);
  f.fill();
  phone.save('failed');
  assert.equal(f.store.getUsageCounters().lifetime,1);
  assert.equal(f.store.uploadCounts().uploaded,1);
});

test('a read failure while gathering deferred counters aborts the outbox commit',()=>{
  const f=fixture(), phone=f.launch();
  phone.save('first');
  phone.usage.outcome('strava','uploaded');
  const previous=f.store.getSubmissions();
  const read=f.storage.getItem, counts=f.store.uploadCounts;
  f.store.uploadCounts=()=>{
    f.storage.getItem=()=>{throw Error('unavailable');};
    try { return counts(); } finally { f.storage.getItem=read; }
  };
  phone.save('second');
  assert.deepEqual(f.store.getSubmissions(),previous);
  assert.equal(f.store.getUsageCounters().lifetime,1);
  assert.equal(counts().uploaded,1);
});
