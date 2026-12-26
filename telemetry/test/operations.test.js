import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {timingSafeEqual,randomBytes,createHmac} from 'node:crypto';
import {inspect,stop,warnings,summarySQL,maintenanceReady} from '../operations.mjs';
import production from '../src/production.js';
import {batchStatements} from '../src/batch.js';
import {examples} from '../pilot/batches.mjs';

import {config as cfg} from '../operations.mjs';
const db=cfg.d1_databases[0];
test('production requires exactly hourly cleanup and daily retention',()=>{
  const expected=['0 * * * *','15 3 * * *'];
  assert.ok(maintenanceReady(expected));
  assert.ok(maintenanceReady(JSON.parse(readFileSync('wrangler.production.example.jsonc')).triggers.crons));
  assert.equal(maintenanceReady(expected.slice(0,1)),false);
  assert.equal(maintenanceReady([...expected,'*/5 * * * *']),false);
});

function fixture(){
  const route={enabled:true,previews_enabled:false};
  const settings={bindings:[{name:'DB',type:'d1',database_id:db.database_id},
    {name:'COLLECTION_ENABLED',type:'plain_text',text:'true'},
    ...['RELEASES','ISSUER_KEY','EXPIRES_AT_MS','DELIVERY_ROUTES'].map(name=>({name}))],
    logpush:false,tail_consumers:[],observability:{enabled:false}};
  const changes=[];
  async function api(path,method='GET',body){
    if(path.endsWith('/settings')) return settings;
    if(path.endsWith('/schedules')) return {schedules:cfg.triggers.crons.map(cron=>({cron}))};
    if(path.endsWith('/query')){
      assert.equal(body.sql,summarySQL);
      return [{success:true,results:[{day:'2026-12-24',reports:0,writes:0,staleChallenges:0,
        staleReceipts:0,overdue:0,quarantined:0}]}];
    }
    if(path.endsWith(db.database_id))return {jurisdiction:'eu',name:db.database_name};
    if(path==='/graphql') return {pacelet:[{sum:{requests:12}}],
      workersInvocationsAdaptive:[{sum:{requests:32,errors:0}}],
      d1AnalyticsAdaptiveGroups:[{sum:{rowsRead:300,rowsWritten:0}}]};
    if(path.endsWith('/subdomain') && method==='GET') return route;
    changes.push([path,method,body]);
    if(method==='POST' && path.endsWith('/subdomain')) Object.assign(route,body);
    else if(method==='DELETE' && path.endsWith('/secrets/RELEASES'))
      settings.bindings=settings.bindings.filter(b=>b.name!=='RELEASES');
    else throw Error('Unexpected operation');
  }
  return {settings,api,changes};
}

test('status and dry run never mutate, unknown and high usage produce warnings',async()=>{
  const {api,changes}=fixture();
  const snapshot=await inspect(api,'2026-12-24T12:00:00Z');
  assert.deepEqual(warnings(snapshot,true),[]);
  assert.ok(warnings(snapshot).length);
  for(const [key,value] of Object.entries({requests:80000,rowsRead:4000000,rowsWritten:80000,
    writes:32000,reports:800,quarantined:1,staleReceipts:1,overdue:1,staleChallenges:1,requestsMissing:null,
    maintenance:false,eu:false,observability:'unconfirmed',workerRequests:501,errors:1})){
    assert.ok(warnings({...snapshot,[key==='requestsMissing'?'requests':key]:value},true).length,key);
  }
  assert.ok((await stop(api)).dryRun);
  assert.deepEqual(changes,[]);
});

test('shutdown refuses a different database and still revokes if route closure fails',async()=>{
  const {api,settings,changes}=fixture();
  settings.bindings[0].database_id='other';
  await assert.rejects(stop(api,true));
  assert.deepEqual(changes,[]);
  settings.bindings[0].database_id=db.database_id;
  await assert.rejects(stop(async(path,method,body)=>{
    if(method==='POST')throw Error('unavailable');
    return api(path,method,body);
  },true));
  assert.equal(changes[0][1],'DELETE');
});

test('shutdown blocks new challenges and an already signed submission',async t=>{
  Object.defineProperty(crypto.subtle,'timingSafeEqual',{value:timingSafeEqual,configurable:true});
  t.after(()=>{delete crypto.subtle.timingSafeEqual;});
  const hex=n=>randomBytes(n).toString('hex');
  const host='example-stats.fixture.workers.dev',challenge='/'+hex(12),report='/'+hex(12);
  const cohort='rel-'+hex(12),credential=hex(32),reportKey=hex(32),expiresAt=Date.now()+600000;
  const env={COLLECTION_ENABLED:'true',EXPIRES_AT_MS:String(expiresAt),ISSUER_KEY:hex(32),
    DELIVERY_ROUTES:JSON.stringify({host,challenge,report}),REPORT_LIMIT:{limit:()=>({success:true})},
    RELEASES:JSON.stringify({[cohort]:{enabled:true,scope:'batch',expiresAt,credential,reportKey}})};
  const headers={'X-Pacelet-Release':cohort,Authorization:'Bearer '+credential};
  const get=()=>production.fetch(new Request('https://'+host+challenge,{method:'POST',headers}),env);
  const first=await get();
  assert.equal(first.status,200);
  const nonce=await first.text(),body=JSON.stringify({...examples().running,schema:4,submission:hex(16)});
  const mac=createHmac('sha256',Buffer.from(reportKey,'hex'))
    .update(['pacelet-v3',host,'POST',report,nonce,body].join('\n')).digest('hex');
  const request=new Request('https://'+host+report,{method:'POST',body,headers:{...headers,
    'Content-Type':'application/json','X-Pacelet-Challenge':nonce,'X-Pacelet-MAC':mac}});
  const {api,changes}=fixture();
  const result=await stop(async(...args)=>{
    const response=await api(...args);
    if(args[1]==='DELETE') delete env.RELEASES;
    return response;
  },true);
  assert.ok(result.registryAbsent && result.routesClosed && result.redeployClosedConfig);
  assert.deepEqual(changes,[['/workers/scripts/'+cfg.name+'/subdomain','POST',{enabled:false,previews_enabled:false}],
    ['/workers/scripts/'+cfg.name+'/secrets/RELEASES','DELETE',undefined]]);
  assert.equal((await get()).status,503);
  assert.equal((await production.fetch(request,env)).status,503);
  assert.equal(request.bodyUsed,false);
});

test('one thousand saves, quarantine, rollback and scheduled cleanup while closed',async t=>{
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  for(const f of ['0001_counters','0002_review','0003_signed_delivery','0004_retention'])
    sql.exec(readFileSync('migrations/'+f+'.sql','utf8'));
  const db={
    prepare:text=>Object.assign(()=>sql.prepare(text).run(),{bind:(...args)=>()=>sql.prepare(text).run(...args)}),
    batch(statements){
      sql.exec('BEGIN');
      try{for(const run of statements)run();sql.exec('COMMIT');}
      catch(e){sql.exec('ROLLBACK');throw e;}
    }
  };
  const now=Date.now(),day=86400000,examplesBySport=examples();
  const save=i=>{
    const report={...examplesBySport[['running','walking','cycling'][i%3]],schema:4};
    db.batch([db.prepare('INSERT INTO pilot_spent VALUES (?,?)').bind('n'+i,Math.floor(now/60000)+3),
      db.prepare('INSERT INTO batch_receipts VALUES (?,?)').bind('r'+i,Math.ceil(now/3600000)+168),
      ...batchStatements(db,report,now)]);
  };
  for(let i=0;i<1000;i++)save(i);
  assert.throws(()=>save(1000),/CHECK constraint/);
  const read=()=>sql.prepare(summarySQL).get();
  sql.exec("INSERT INTO pilot_spent VALUES ('waiting',unixepoch()/60-59),('late',unixepoch()/60-76)");
  assert.equal(read().staleChallenges,1);
  assert.equal(read().reports,1000);
  assert.equal(read().quarantined,1);
  const count=name=>sql.prepare('SELECT COUNT(*) n FROM '+name).get().n;
  assert.equal(count('batch_receipts'),1000);
  assert.equal(count('accepted_counters'),0);
  const sweep=(days,cron)=>production.scheduled({scheduledTime:now+days*day,cron},{DB:db,COLLECTION_ENABLED:'false'});
  await sweep(1,'0 * * * *');
  assert.equal(count('pilot_spent'),0);
  assert.equal(count('batch_receipts'),1000);
  await sweep(8,'0 * * * *');
  assert.equal(count('batch_receipts'),0);
  await sweep(30,'15 3 * * *');
  assert.equal(count('daily_bins'),0);
  assert.equal(count('omitted_days'),1);
  assert.equal(count('accepted_counters'),0);
});
