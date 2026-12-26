// Bridge the unzipped Dev app's XHR calls to a local Worker without DNS or
// external HTTP. The server issuer key is generated after packaging.
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {derive,validBatch} from '../src/batch.js';

export async function withLocalWorker(config,run,revoked=false) {
  const production=config.cohort.startsWith('rel-');
  const target=JSON.parse(readFileSync(production?'wrangler.production.example.jsonc':'wrangler.batch.jsonc'));
  const {host,challenge,report,cohort,credential,reportKey}=config;
  const expiresAt=Date.now()+300000;
  const release={scope:'batch',enabled:!revoked,expiresAt,credential,reportKey};
  const env={
    DB:{type:'d1',id:'package-test'},
    REPORT_LIMIT:{type:'rate-limit',namespace:'1003',simple:{limit:120,period:60}}
  };
  for(const [name,value] of Object.entries({PILOT_ENABLED:'true',EXPIRES_AT_MS:String(expiresAt),
    ISSUER_KEY:randomBytes(32).toString('hex'),RELEASES:JSON.stringify({[cohort]:release})})){
    env[name]={type:'text',value};
  }
  if(production) {
    env.COLLECTION_ENABLED={type:'text',value:'true'};
    env.DELIVERY_ROUTES={type:'text',value:JSON.stringify({host,challenge,report})};
    delete env.PILOT_ENABLED;
  }
  const modules={'packaging/local.js':{type:'esm',contents:`
    import {batchHandler} from '../pilot/batch.js';
    export default {fetch:batchHandler(...${JSON.stringify([host,challenge,report])})};`}};
  for(const path of ['src/production.js','src/closed.js','pilot/batch.js','pilot/direct.js','pilot/protocol.js','src/batch.js',
    'src/worker.js','src/counters.js','src/validation.js']){
    modules[path]={type:'esm',contents:readFileSync(path,'utf8')};
  }
  const mf=new Miniflare({cf:false,logRequests:false,workers:[{config:{
    name:target.name,compatibilityDate:target.compatibility_date,
    manifest:{mainModule:production?target.main:'packaging/local.js',modulesRoot:process.cwd(),modules},env,exports:{}
  }}]});
  try {
    const db=await mf.getD1Database('DB');
    for(const path of ['migrations/0001_counters.sql','migrations/0002_review.sql','migrations/0003_signed_delivery.sql','migrations/0004_retention.sql']){
      await db.exec(readFileSync(path,'utf8').replace(/^--.*$/gm,'').trim().replace(/\s+/g,' ').replace(/; /g,';\n'));
    }
    return await run(mf,db);
  } finally { await mf.dispose(); }
}

export async function verifyWorker(config,launch,revoked=false) {
  const {host,challenge,report}=config;
  return withLocalWorker(config,async (mf,db)=>{
    async function dispatch(xhr,path,status) {
      assert.ok(xhr.method==='POST' && xhr.url==='https://'+host+path);
      const res=await mf.dispatchFetch(xhr.url,{method:xhr.method,headers:xhr.headers,body:xhr.body});
      assert.equal(res.status,status);
      return {status,responseURL:xhr.url,responseText:await res.text()};
    }
    if(revoked){
      const blocked=launch();
      const xhr=blocked.calls[0];
      Object.assign(xhr,await dispatch(xhr,challenge,401)).onload();
      assert.equal(blocked.save(2).type,'cycling');
      assert.ok(!blocked.tick() && !blocked.tick(60000));
      assert.equal(blocked.calls.length,1);
      for(const table of ['pilot_spent','batch_budget','review_days','daily_bins']){
        assert.equal(await db.prepare('SELECT COUNT(*) n FROM '+table).first('n'),0);
      }
      console.log('Revoked release stopped sending. New workouts still saved and D1 stayed empty.');
      return;
    }
    const cancelled=launch();
    const pending=cancelled.calls[0];
    const delayed=await dispatch(pending,challenge,200);
    cancelled.withdraw();
    assert.ok(pending.aborted);
    Object.assign(pending,delayed).onload();
    assert.equal(cancelled.calls.length,1);
    assert.equal(cancelled.storage.get('paceletUsageChoice'),'1');
    const session=launch();
    const first=session.calls[0];
    Object.assign(first,await dispatch(first,challenge,200)).onload();
    assert.equal(session.calls.length,2);
    const second=session.calls[1];
    const batch=JSON.parse(second.body);
    assert.ok(validBatch(batch));
    const bin=key=>batch.counters.find(r=>r.metric===key)?.bin;
    assert.equal(bin('activity'),'running');
    assert.equal(bin('distance'),'5km');
    assert.equal(bin('pace'),'5:00-5:09/km');
    assert.equal(bin('feature'),'history');
    // D1 commits, but the phone loses the acknowledgement. Deliver it only
    // after both the watchdog and cooldown have fired.
    const late=await dispatch(second,report,204);
    assert.ok(session.tick(10000) && second.aborted);
    assert.ok(session.tick(60000));
    Object.assign(second,late).onload();
    assert.ok(!session.tick());
    assert.equal(session.calls.length,2);
    await dispatch(second,report,409);
    const expected=batch.counters.concat(derive(batch.counters));
    const rows=await db.prepare('SELECT metric,activity,bin,count FROM daily_bins').all();
    assert.deepEqual(new Set(rows.results),new Set(expected.map(r=>({activity:'',...r}))));
    assert.equal(await db.prepare('SELECT reports FROM batch_budget').first('reports'),1);
    for(const value of session.storage.values()){
      for(const secret of Object.values(config))assert.ok(!value.includes(secret));
    }
    // A later save is counted first. Then use a fresh challenge to recover
    // the lost acknowledgement without incrementing the original bins.
    session.save(2);
    assert.ok(session.tick());
    for(const index of [2,4]){
      const next=session.calls[index];
      Object.assign(next,await dispatch(next,challenge,200)).onload();
      const req=session.calls[index+1];
      if(index===4)assert.ok(req.body===second.body && next!==first);
      Object.assign(req,await dispatch(req,report,204)).onload();
      if(index===2)assert.ok(session.tick());
    }
    assert.equal(await db.prepare('SELECT reports FROM batch_budget').first('reports'),2);
    assert.equal(await db.prepare('SELECT COUNT(*) n FROM batch_receipts').first('n'),2);
    assert.equal(await db.prepare("SELECT count FROM daily_bins WHERE metric='activity' AND bin='running'").first('count'),1);
    assert.ok(!session.tick());
    console.log('Packaged sender recovered a lost acknowledgement. Two saves, two D1 receipts, no duplicate.');
  },revoked);
}
