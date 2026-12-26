import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {Miniflare} from 'miniflare';
import reduced from '../pilot/reduced.cjs';
import phone from '../pilot/phone.cjs';
import delivery from '../../src/pkjs/telemetry_delivery.js';

const batchConfig = JSON.parse(readFileSync('wrangler.batch.jsonc'));
const directConfig = JSON.parse(readFileSync('wrangler.direct.jsonc'));
const config = JSON.parse(readFileSync('wrangler.pilot.jsonc'));
const host = 'https://pacelet-pilot.invalid';
const makeKey = () => randomBytes(32).toString('hex');
const mockHeaders = {'CF-Access-Client-Id':'fixture','CF-Access-Client-Secret':'fixture-only'};

async function setup(t, overrides={}, direct=false) {
  const batch=direct==='batch';
  const target = batch ? batchConfig : direct ? directConfig : config;
  const credential = makeKey();
  const reportKey = makeKey();
  const {MODE:mode,SCOPE:scope=batch?'batch':'exercise',OTHER_RELEASE:other,CAPTURE_REPORT:capture,...settings} = overrides;
  const release = {scope,enabled:true,expiresAt:Date.now()+300000,credential,reportKey};
  const headers = direct ? {'X-Pacelet-Release':'local-test',Authorization:'Bearer '+credential} : mockHeaders;
  const env = {
    DB:{type:'d1',id:'test-db'},
    REPORT_LIMIT:{type:'rate-limit',namespace:'1001',simple:{limit:120,period:60}}
  };
  for (const [key,value] of Object.entries({...target.vars,PILOT_ENABLED:'true',
    ISSUER_KEY:makeKey(), EXPIRES_AT_MS:String(Date.now()+600000),
    ...(direct ? {RELEASES:JSON.stringify({'local-test':release,other})} : {REPORT_KEY:reportKey}), ...settings})) {
    env[key] = {type:'text',value};
  }
  // Stand-in for the edge, never included in the pilot Worker.
  const modules = direct ? {} : {'test/edge.js':{type:'esm',contents:`
    import worker from '../pilot/worker.js';
    export default {
      fetch(request,env) {
        const ctx = request.headers.get('CF-Access-Client-Id')==='fixture' &&
          request.headers.get('CF-Access-Client-Secret')==='fixture-only' ?
          {access:{aud:'local-audience'}} : {};
        return worker.fetch(request,env,ctx);
      },
      scheduled:worker.scheduled
    };`}};
  for (const path of [target.main,...(batch?['pilot/direct.js','src/batch.js']:[]),'pilot/protocol.js','src/worker.js','src/counters.js','src/validation.js']) {
    modules[path]={type:'esm',contents:readFileSync(path,'utf8')};
  }
  const mf = new Miniflare({cf:false,logRequests:false,workers:[{config:{
    name:target.name, compatibilityDate:target.compatibility_date,
    manifest:{mainModule:direct ? target.main : 'test/edge.js', modulesRoot:process.cwd(),modules},env,exports:{}
  }}]});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  for(const file of ['migrations/0001_counters.sql','migrations/0002_review.sql','migrations/0004_retention.sql','pilot/schema.sql',...(batch?['pilot/batch.sql']:[])]) {
    await db.exec(readFileSync(file,'utf8').replace(/^--.*$/gm,'').trim().replace(/\s+/g,' ').replace(/; /g,';\n'));
  }
  const send = (path,requestHeaders=headers,body=null) =>
    mf.dispatchFetch(host+path,{method:'POST',headers:requestHeaders,body});
  const calls = [], timers=new Set();
  let pending;
  class XHR {
    headers={};
    open(method,url,async) { this.url=url; this.async=async; this.method=method; }
    setRequestHeader(name,value) { this.headers[name]=value; }
    send(body) {
      calls.push(this);
      this.body=body;
      if (capture && body) return;
      pending = mf.dispatchFetch(this.url,{method:this.method,headers:this.headers,body}).then(async r=>{
        this.status=r.status;
        this.responseText=await r.text();
      });
    }
    abort() { this.aborted=true; this.onabort(); }
  }
  const state={consent:true};
  const sender=(batch ? delivery.createBatchDelivery : mode ? reduced.create : delivery.createDelivery)({
    mode,random:()=>0,nowMs:()=>0,
    enabled:true,canSend:()=>state.consent,
    transport:direct ? (batch?phone.createBatchTransport:phone.createDirectTransport)({credential,reportKey,cohort:'local-test',XMLHttpRequest:XHR}) :
      phone.createTransport({accessId:'fixture',accessSecret:'fixture-only',reportKey,
      cohort:overrides.COHORT || 'local-test',host:overrides.PILOT_HOST,XMLHttpRequest:XHR}),
    setTimeoutFn(fn,ms){fn.ms=ms;timers.add(fn);return fn;},
    clearTimeoutFn(fn){timers.delete(fn);}
  });
  async function begin(enqueue=true) {
    if (enqueue) sender.increment('distance','5km','running');
    const [tick]=timers;
    assert.equal(tick.ms,batch ? 0 : mode && calls.length ? 15000 : 1000);
    timers.delete(tick);
    tick();
    await pending;
    return calls.at(-1);
  }
  async function submit(enqueue=true) {
    const challenge=await begin(enqueue);
    assert.equal(challenge.status,200);
    challenge.onload();
    await pending;
    const report=calls.at(-1);
    report.onload();
    return report;
  }
  return {mf,db,send,begin,submit,state,timers,calls,sender,headers,release};
}

test('pilot has no deployable credentials, public route or production DB binding',()=>{
  assert.equal(config.vars.PILOT_ENABLED,'false');
  assert.equal(config.workers_dev,false);
  assert.equal(config.preview_urls,false);
  assert.match(config.d1_databases[0].database_id,/^0{8}-0000-0000-0000-0{12}$/);
  assert.equal(phone.createTransport({}),null);
  assert.equal(delivery.createDelivery({enabled:true,canSend:()=>true,transport:null}),null);
});

test('access context required for every request and unsigned routes absent',async t=>{
  const {send,db}=await setup(t);
  assert.equal((await send('/v2/challenge',{'Cf-Access-Jwt-Assertion':'bogus'})).status,403);
  assert.equal((await send('/v1/report')).status,404);
  assert.equal((await send('/v2/report')).status,401);
  assert.equal((await send('/v2/challenge?x=1')).status,404);
  assert.equal(await db.prepare('SELECT count(*) n FROM pilot_spent').first('n'),0);
});

test('jsSHA phone and Worker Web Crypto agree, duplicate delivery cannot add counts',async t=>{
  const {submit,send,db,calls,timers}=await setup(t);
  const r=await submit();
  assert.equal(r.status,204);
  assert.equal(timers.size,0);
  assert.equal(calls.length,2);
  assert.ok(calls.every(c=>c.async && c.method==='POST'));
  assert.equal(calls[0].body,null);
  assert.equal((await send('/v2/report',r.headers,r.body)).status,409);
  assert.equal((await send('/v2/report',r.headers,r.body+' ')).status,401);
  assert.equal((await send('/v2/report',r.headers,r.body.replace('5km','6km'))).status,401);
  assert.equal((await send('/v2/report',{...r.headers,'CF-Access-Client-Id':'wrong'},r.body)).status,403);
  assert.equal(await db.prepare('SELECT reports FROM review_days').first('reports'),1);
  assert.equal(await db.prepare('SELECT count FROM daily_bins').first('count'),1);
  assert.equal(await db.prepare('SELECT count(*) n FROM accepted_counters').first('n'),0);
  const next=await submit();
  assert.equal(next.status,204);
  assert.notEqual(next.headers['X-Pacelet-Challenge'],r.headers['X-Pacelet-Challenge']);
});

for (const direct of [false,true]) test((direct ? 'direct ' : 'Access ') + 'withdrawal during challenge prevents the signed POST',async t=>{
  const f=await setup(t,{},direct);
  const challenge=await f.begin();
  f.state.consent=false;
  challenge.onload();
  assert.equal(f.calls.length,1);
  assert.equal(f.timers.size,0);
  assert.ok(challenge.aborted);
});

for (const direct of [false,true]) test((direct ? 'direct ' : 'Access ') + 'daily budget rolls back all writes, concurrent resubmission can commit once',async t=>{
  const {db,submit,send}=await setup(t,{},direct);
  await db.prepare("INSERT INTO pilot_budget VALUES (date('now'),1000)").run();
  const r=await submit();
  assert.equal(r.status,503);
  for (const table of ['daily_bins','review_days','pilot_spent']) {
    assert.equal(await db.prepare('SELECT COUNT(*) n FROM '+table).first('n'),0);
  }
  await db.prepare('UPDATE pilot_budget SET reports=999').run();
  const results=await Promise.all([1,2].map(()=>send('/v2/report',r.headers,r.body)));
  assert.deepEqual(results.map(v=>v.status).sort(),[204,409]);
  assert.equal(await db.prepare('SELECT reports FROM pilot_budget').first('reports'),1000);
  assert.equal(await db.prepare('SELECT count FROM daily_bins').first('count'),1);
});

for (const [label,settings,status] of [
  ['missing audience',{ACCESS_AUD:''},403],
  ['unrecognised audience',{ACCESS_AUD:'other'},403],
  ['expired cohort',{EXPIRES_AT_MS:'1'},503],
  ['missing signing key',{REPORT_KEY:''},503],
  ['disabled pilot',{PILOT_ENABLED:'false'},503]
]) test(label+' stops challenge issuance',async t=>{
  const {send}=await setup(t,settings);
  assert.equal((await send('/v2/challenge')).status,status);
});

test('expired challenges fail before storage and cleanup keeps unexpired reservations',async t=>{
  const {createHmac}=await import('node:crypto');
  const issuer=makeKey(), signing=makeKey();
  const {db,send,mf}=await setup(t,{ISSUER_KEY:issuer,REPORT_KEY:signing});
  const now=Date.now(), minute=Math.floor(now/60000);
  const hmac=(key,text)=>createHmac('sha256',Buffer.from(key,'hex')).update(text).digest('hex');
  const value=['local-test',minute-3,randomBytes(16).toString('hex')].join('.');
  const challenge=value+'.'+hmac(issuer,value);
  const body=JSON.stringify({schema:2,metric:'feature',bins:{route:1}});
  const signed=['pacelet-v2','pacelet-pilot.invalid','POST','/v2/report',challenge,body].join('\n');
  const headers={...mockHeaders,'Content-Type':'application/json',
    'X-Pacelet-Challenge':challenge,'X-Pacelet-MAC':hmac(signing,signed)};
  assert.equal((await send('/v2/report',headers,body)).status,401);
  assert.equal(await db.prepare('SELECT count(*) n FROM pilot_spent').first('n'),0);
  await db.prepare("INSERT INTO pilot_spent VALUES ('expired',?),('live',?)").bind(minute,minute+3).run();
  const worker=await mf.getWorker();
  await worker.scheduled({scheduledTime:now,cron:'*/5 * * * *'});
  assert.deepEqual((await db.prepare('SELECT digest FROM pilot_spent').all()).results,[{digest:'live'}]);
});

test('wrong report key suspends delivery without affecting counters', async t=>{
  const {submit,db,timers,sender}=await setup(t,{REPORT_KEY:makeKey()});
  assert.equal((await submit()).status,401);
  sender.increment('activity','walking');
  assert.equal(timers.size,0);
  assert.equal(await db.prepare('SELECT count(*) n FROM review_days').first('n'),0);
});

test('Access baseline first fictional run produces 18 separately signed reports matching the local bins',async t=>{
  const {default: telemetry}=await import('../../src/pkjs/telemetry.js');
  const {sender,submit,timers,calls,db}=await setup(t);
  const engine=telemetry.createTelemetry({
    delivery:sender,
    nowMs:()=>Date.UTC(2026,0,5),
    store:{getUsageChoice:()=>2,getUsageCounters:()=>null,setUsageCounters:()=>true}
  });
  engine.start();
  engine.finish(true,'running',5000,1425,1425,0,0,0);
  assert.equal(calls.length,0);
  const expected=engine.snapshot();
  assert.equal(expected.length,18);
  for(const row of expected) assert.equal((await submit(false)).status,204,row.metric);
  assert.equal(timers.size,0);
  assert.equal(calls.length,36);
  const reports=calls.filter(c=>c.body!==null);
  assert.deepEqual(new Set(reports.map(c=>JSON.parse(c.body))),new Set(expected));
  assert.equal(new Set(reports.map(c=>c.headers['X-Pacelet-Challenge'])).size,18);
  assert.equal(await db.prepare('SELECT reports FROM pilot_budget').first('reports'),18);
  assert.equal(await db.prepare("SELECT count FROM daily_bins WHERE metric='pace' AND bin='4:40-4:49/km'").first('count'),1);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM accepted_counters').first('n'),0);
});

test('cloud pilot is isolated, disabled, and has no simulated Access or public routes',()=>{
  const edge=JSON.parse(readFileSync('wrangler.edge.jsonc'));
  const production=JSON.parse(readFileSync('wrangler.production.example.jsonc'));
  assert.equal(edge.name,'pacelet-auth-pilot');
  assert.equal(edge.workers_dev,false);
  assert.equal(edge.preview_urls,false);
  assert.equal(edge.access,undefined);
  assert.equal(edge.routes,undefined);
  assert.equal(edge.triggers,undefined);
  assert.equal(edge.vars.PILOT_ENABLED,'false');
  assert.deepEqual(Object.keys(edge.vars).sort(),['COHORT','PILOT_ENABLED','PILOT_HOST']);
  assert.equal(edge.d1_databases[0].database_name,'pacelet-auth-pilot-eu');
  assert.notEqual(edge.d1_databases[0].database_id,production.d1_databases[0].database_id);
  assert.equal(phone.createTransport({accessId:'fixture',accessSecret:'fixture',reportKey:makeKey(),
    cohort:'local-test',host:'elsewhere.invalid'}),null);
});

test('cloud hostname is authenticated in the synthetic client and Worker',async t=>{
  const edge=JSON.parse(readFileSync('wrangler.edge.jsonc'));
  const {submit,send,calls}=await setup(t,{PILOT_HOST:edge.vars.PILOT_HOST});
  assert.equal((await send('/v2/challenge')).status,404);
  assert.equal((await submit()).status,204);
  assert.ok(calls.every(c=>new URL(c.url).hostname===edge.vars.PILOT_HOST));
});

test('live check rehearses edge denial, signed receipt and replay without external requests',async t=>{
  const {checkEdge}=await import('../pilot/edge-check.mjs');
  const edge=JSON.parse(readFileSync('wrangler.edge.jsonc'));
  const reportKey=makeKey();
  const {mf,db}=await setup(t,{...edge.vars,PILOT_ENABLED:'true',REPORT_KEY:reportKey});
  const credentials={accessId:'fixture',accessSecret:'fixture-only',reportKey};
  const direct=(url,init)=>mf.dispatchFetch(url,init);
  await assert.rejects(checkEdge(credentials,direct),/Expected an Access denial/);
  const gated=(url,init)=>{
    assert.equal(init.redirect,'manual');
    if (!init.headers['CF-Access-Client-Id']) return new Response(null,{status:403});
    return direct(url,init);
  };
  assert.deepEqual(await checkEdge(credentials,gated),[403,200,204,409]);
  assert.equal(await db.prepare('SELECT reports FROM pilot_budget').first('reports'),1);
});

test('direct pilot is disabled, local-only and cannot fall back to Access',()=>{
  assert.deepEqual(directConfig.vars,{PILOT_ENABLED:'false'});
  assert.equal(directConfig.workers_dev,false);
  assert.equal(directConfig.preview_urls,false);
  assert.equal(directConfig.observability.enabled,false);
  assert.equal(directConfig.access,undefined);
  assert.equal(directConfig.routes,undefined);
  assert.equal(directConfig.d1_databases[0].database_id,'00000000-0000-0000-0000-000000000001');
  const options={cohort:'local-test',credential:makeKey(),reportKey:makeKey()};
  assert.equal(phone.createDirectTransport({...options,host:'elsewhere.invalid'}),null);
  assert.equal(phone.createDirectTransport({...options,credential:options.reportKey}),null);
  assert.equal(phone.createDirectTransport({...options,credential:''}),null);
  assert.equal(phone.createTransport(options),null);
});

async function emptyPilot(db) {
  for (const table of ['daily_bins','review_days','pilot_spent','pilot_budget']) {
    assert.equal(await db.prepare('SELECT COUNT(*) n FROM '+table).first('n'),0,table);
  }
}

test('direct checks the credential before parsing or consuming the shared burst allowance',async t=>{
  const {send,headers,mf,db}=await setup(t,{},true);
  for (const h of [{},mockHeaders,{...headers,Authorization:'Bearer '+makeKey()},
      {...headers,'X-Pacelet-Release':'unknown'},{...headers,'X-Pacelet-Release':'constructor'}]) {
    assert.equal((await send('/v2/challenge',h)).status,401);
    assert.equal((await send('/v2/report',h,'invalid body')).status,401);
  }
  assert.equal((await send('/v2/challenge?foo=1')).status,404);
  assert.equal((await send('/v1/report')).status,404);
  assert.equal((await send('/v2/challenge',headers,'unexpected')).status,400);
  for (const url of ['http://pacelet-pilot.invalid','https://elsewhere.invalid']) {
    assert.equal((await mf.dispatchFetch(url+'/v2/challenge',{method:'POST',headers})).status,404);
  }
  assert.equal((await mf.dispatchFetch(host+'/v2/challenge',{headers})).status,405);
  await emptyPilot(db);
});

test('direct binds both calls to one release and rejects modified or oversized reports',async t=>{
  const other={scope:"exercise",enabled:true,expiresAt:Date.now()+60000,credential:makeKey(),reportKey:makeKey()};
  const {begin,send,db,calls}=await setup(t,{OTHER_RELEASE:other,CAPTURE_REPORT:true},true);
  const challenge=await begin();
  assert.equal(challenge.status,200);
  challenge.onload();
  const report=calls[1];
  const h=report.headers;
  assert.ok(calls.every(c=>c.headers.Authorization && !c.headers['CF-Access-Client-Id']));
  const alternate={'X-Pacelet-Release':'other',Authorization:'Bearer '+other.credential};
  assert.equal((await send('/v2/challenge',alternate)).status,200);
  assert.equal((await send('/v2/report',{...h,...alternate},report.body)).status,401);
  assert.equal((await send('/v2/report',{...h,Authorization:'Bearer '+makeKey()},report.body)).status,401);
  assert.equal((await send('/v2/report',h,report.body.replace('5km','6km'))).status,401);
  assert.equal((await send('/v2/report',h,'x'.repeat(4097))).status,413);
  assert.equal((await send('/v2/report',h,'{}')).status,400);
  assert.equal((await send('/v2/report',{...h,'X-Pacelet-MAC':makeKey()},report.body)).status,401);
  await emptyPilot(db);
  assert.equal((await send('/v2/report',h,report.body)).status,204);
  assert.equal(await db.prepare('SELECT reports FROM pilot_budget').first('reports'),1);
  assert.deepEqual((await db.prepare('SELECT bin,count FROM daily_bins').all()).results,[{bin:'5km',count:1}]);
});

test('revoking one release blocks outstanding signed requests and leaves the next release working',async t=>{
  const issuer=makeKey();
  const old=await setup(t,{ISSUER_KEY:issuer,CAPTURE_REPORT:true},true);
  const challenge=await old.begin();
  assert.equal(challenge.status,200);
  challenge.onload();
  const report=old.calls[1];
  const current={...old.release,credential:makeKey(),reportKey:makeKey()};
  const releases={'local-test':{...old.release,enabled:false},current,
    expired:{...current,expiresAt:1},invalid:{...current,reportKey:issuer}};
  const {send,db}=await setup(t,{ISSUER_KEY:issuer,RELEASES:JSON.stringify(releases)},true);
  assert.equal((await send('/v2/challenge',old.headers)).status,401);
  assert.equal((await send('/v2/report',report.headers,report.body)).status,401);
  for (const [name,status] of [['current',200],['expired',401],['invalid',503]]) {
    const h={'X-Pacelet-Release':name,Authorization:'Bearer '+current.credential};
    assert.equal((await send('/v2/challenge',h)).status,status);
  }
  await emptyPilot(db);
});

for (const [label,vars] of [
  ['shutdown',{PILOT_ENABLED:'false'}],['pilot expiry',{EXPIRES_AT_MS:'1'}],
  ['missing issuer',{ISSUER_KEY:''}],['invalid registry',{RELEASES:'{'}]
]) test('direct fails closed on '+label,async t=>{
  const {send,db}=await setup(t,vars,true);
  assert.equal((await send('/v2/challenge')).status,503);
  assert.equal((await send('/v2/report')).status,503);
  await emptyPilot(db);
});

test('direct rejects credentials before the rate limiter, body reader and database',async t=>{
  // Node exposes the Workers timingSafeEqual extension on node:crypto instead.
  const subtle=crypto.subtle;
  Object.defineProperty(subtle,'timingSafeEqual',{value:timingSafeEqual,configurable:true});
  t.after(()=>{delete subtle.timingSafeEqual;});
  const {default:worker}=await import('../pilot/direct.js');
  const now=Date.now();
  const release={scope:"exercise",enabled:true,expiresAt:now+60000,credential:makeKey(),reportKey:makeKey()};
  const touched=[];
  const env={PILOT_ENABLED:'true',ISSUER_KEY:makeKey(),EXPIRES_AT_MS:String(now+60000),
    RELEASES:JSON.stringify({test:release}),
    get DB(){touched.push('database');},
    REPORT_LIMIT:{limit(){touched.push('limiter');return {success:false};}}};
  const request={method:'POST',url:host+'/v2/report',
    headers:new Headers({'X-Pacelet-Release':'test',Authorization:'Bearer '+makeKey()}),
    get body(){touched.push('body');}};
  assert.equal((await worker.fetch(request,env)).status,401);
  assert.deepEqual(touched,[]);
});

test('direct refuses a correctly signed expired challenge before writing',async t=>{
  const {createHmac}=await import('node:crypto');
  const issuer=makeKey();
  const {headers,release,db,send}=await setup(t,{ISSUER_KEY:issuer},true);
  const mac=(key,text)=>createHmac('sha256',Buffer.from(key,'hex')).update(text).digest('hex');
  const value=['local-test',Math.floor(Date.now()/60000)-3,randomBytes(16).toString('hex')].join('.');
  const challenge=value+'.'+mac(issuer,value);
  const body=JSON.stringify({schema:2,metric:'distance',activity:'running',bins:{'5km':1}});
  const signed=['pacelet-v2','pacelet-pilot.invalid','POST','/v2/report',challenge,body].join('\n');
  const auth={...headers,'Content-Type':'application/json','X-Pacelet-Challenge':challenge,
    'X-Pacelet-MAC':mac(release.reportKey,signed)};
  assert.equal((await send('/v2/report',auth,body)).status,401);
  await emptyPilot(db);
});

for (const [mode,expected] of [
  ['usage',['weekly_active']],['sample',['distance']],['detail',['distance','pace']]
]) test('direct '+mode+' pilot sends only selected counters from a full synthetic session',async t=>{
  const {default:telemetry}=await import('../../src/pkjs/telemetry.js');
  const {sender,submit,timers,calls,db}=await setup(t,{MODE:mode,SCOPE:mode==='usage'?'usage':'exercise'},true);
  const engine=telemetry.createTelemetry({
    delivery:sender,nowMs:()=>Date.UTC(2026,0,5),
    store:{getUsageChoice:()=>2,getUsageCounters:()=>null,setUsageCounters:()=>true}
  });
  engine.settings(1,true,true,true,'ios');
  engine.acquisition('start');
  engine.acquisition('locked');
  engine.start();
  engine.feature('route');
  engine.finish(true,'running',5000,1425,1425,0,0,0);
  assert.equal(engine.snapshot().length,27);
  for (const metric of expected) {
    const r=await submit(false);
    assert.equal(r.status,204);
    assert.deepEqual(JSON.parse(r.body),engine.snapshot().find(row=>row.metric===metric));
  }
  assert.equal(timers.size,0);
  assert.equal(calls.length,2*expected.length);
  assert.equal(await db.prepare('SELECT reports FROM pilot_budget').first('reports'),expected.length);
});

for (const [scope,metric,bin,activity,count] of [
  ['usage','distance','5km','running',1],
  ['usage','weekly_active','active',undefined,2],
  ['exercise','weekly_active','active',undefined,1],
  ['exercise','distance','5km','running',5],
  ['exercise','weekday','mon',undefined,1]
]) test(scope+' release refuses signed '+metric+' x'+count+' before storage',async t=>{
  const {sender,submit,db}=await setup(t,{SCOPE:scope},true);
  for(let i=0;i<count;i++) sender.increment(metric,bin,activity);
  assert.equal((await submit(false)).status,403);
  await emptyPilot(db);
});

test('missing direct scope fails closed',async t=>{
  const {send,db}=await setup(t,{SCOPE:null},true);
  assert.equal((await send('/v2/challenge')).status,503);
  await emptyPilot(db);
});

test('a concentrated pilot day is quarantined before appearing in accepted exercise counts',async t=>{
  const {db,mf,submit}=await setup(t,{},true);
  const report=await submit();
  assert.equal(report.status,204);
  await db.batch([
    db.prepare('UPDATE daily_bins SET count=251'),
    db.prepare('UPDATE review_days SET reports=251,units=251')
  ]);
  const worker=await mf.getWorker();
  await worker.scheduled({scheduledTime:Date.now()+3*86400000,cron:'15 3 * * *'});
  assert.equal(await db.prepare('SELECT status FROM review_days').first('status'),'quarantined');
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM accepted_counters').first('n'),0);
});

import {examples} from '../pilot/batches.mjs';
import {createHmac} from 'node:crypto';
import {validBatch,batchStatements,derive} from '../src/batch.js';

async function signedBatch(f,body,domain='pacelet-v3') {
  const challenge=await (await f.send('/v3/challenge')).text();
  const msg=[domain,'pacelet-pilot.invalid','POST','/v3/report',challenge,body].join('\n');
  const mac=createHmac('sha256',Buffer.from(f.release.reportKey,'hex')).update(msg).digest('hex');
  const headers={...f.headers,'Content-Type':'application/json',
    'X-Pacelet-Challenge':challenge,'X-Pacelet-MAC':mac};
  return (payload=body)=>f.send('/v3/report',headers,payload);
}

test('actual batch phone transport, Worker, D1 and closed-day rollup agree',async t=>{
  const {default:telemetry}=await import('../../src/pkjs/telemetry.js');
  const f=await setup(t,{},'batch');
  const engine=telemetry.createTelemetry({delivery:f.sender,nowMs:()=>Date.UTC(2026,0,5),
    store:{getUsageChoice:()=>2,getUsageCounters:()=>null,setUsageCounters:()=>true}});
  engine.start();
  engine.finish(true,'running',5230,1496,1536,1,0,0);
  const r=await f.submit(false);
  assert.equal(r.status,204);
  assert.equal(f.calls.length,2);
  const body=JSON.parse(r.body);
  assert.equal(body.counters.length,18);
  assert.equal((await f.send('/v3/report',r.headers,r.body)).status,409);
  const expected=body.counters.concat(derive(body.counters));
  const db=f.db;
  assert.deepEqual(await db.prepare('SELECT reports,units FROM review_days').first(),{reports:1,units:18});
  assert.deepEqual(await db.prepare('SELECT reports,writes FROM batch_budget').first(),{reports:1,writes:23});
  assert.equal(await db.prepare('SELECT count(*) FROM accepted_counters').first('count(*)'),0);
  const worker=await f.mf.getWorker();
  await worker.scheduled({scheduledTime:Date.now()+3*86400000,cron:'15 3 * * *'});
  const result=await db.prepare("SELECT metric,activity,bin,count FROM accepted_counters").all();
  assert.deepEqual(new Set(result.results),new Set(expected.map(r=>({activity:'',...r}))));
});

test('only a correctly scoped and signed schema 3 batch can mutate batch counters',async t=>{
  const f=await setup(t,{},'batch');
  const valid=JSON.stringify(examples().running);
  assert.equal((await f.send('/v2/challenge')).status,404);
  assert.equal((await f.send('/v3/challenge',{})).status,401);
  assert.equal((await (await signedBatch(f,valid,'pacelet-v2'))()).status,401);
  const send=await signedBatch(f,valid);
  assert.equal((await send(valid.replace('5km','6km'))).status,401);
  for(const invalid of ['{}','{','x'.repeat(8193),valid.replace('{','{"schema":3,'),
    valid.replace('5km','GPS'),valid.replace('running','cycling'),
    valid.replace('"count":1','"count":2'),valid.replace('{"schema"', '{"id":123,"schema"')]) {
    assert.equal((await (await signedBatch(f,invalid))()).status,invalid.length>8192?413:400);
  }
  await emptyPilot(f.db);
  assert.equal(await f.db.prepare('SELECT COUNT(*) n FROM batch_budget').first('n'),0);
  const results=await Promise.all([send(),send()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[204,409]);
  const wrong=await setup(t,{SCOPE:'exercise'},'batch');
  assert.equal((await wrong.send('/v3/challenge')).status,503);
});

test('all bins, budgets and replay state roll back on storage failure or capacity exhaustion',async t=>{
  const f=await setup(t,{},'batch');
  const send=await signedBatch(f,JSON.stringify(examples().running));
  const db=f.db;
  await db.prepare("CREATE TRIGGER fail_last BEFORE INSERT ON daily_bins WHEN NEW.metric='sport_weekday' BEGIN SELECT RAISE(ABORT,'simulated failure'); END").run();
  assert.equal((await send()).status,503);
  await emptyPilot(db);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM batch_budget').first('n'),0);
  await db.prepare('DROP TRIGGER fail_last').run();
  for(const [reports,writes] of [[1000,15000],[999,39968]]) {
    await db.prepare("INSERT OR REPLACE INTO batch_budget VALUES (date('now'),?,?)").bind(reports,writes).run();
    assert.equal((await send()).status,429);
    await emptyPilot(db);
    assert.deepEqual(await db.prepare('SELECT reports,writes FROM batch_budget').first(),{reports,writes});
  }
  await db.prepare('UPDATE batch_budget SET reports=999,writes=39967').run();
  assert.equal((await send()).status,204);
  assert.deepEqual(await db.prepare('SELECT reports,writes FROM batch_budget').first(),{reports:1000,writes:40000});
  assert.equal(await db.prepare('SELECT status FROM review_days').first('status'),'pending');
});

test('all fictional cases pass and local D1 write accounting matches the logical budget',async t=>{
  const {db}=await setup(t,{},'batch');
  for (const [name,body] of Object.entries(examples())) {
    assert.ok(validBatch(body));
    const writes=await db.batch(batchStatements(db,body,Date.now()));
    const n=writes.reduce((sum,r)=>sum+r.meta.rows_written,0);
    const expected=2+body.counters.length+derive(body.counters).length;
    console.log(name,'local writes excluding replay',n,'logical',expected);
    assert.equal(n,expected);
  }
});

test('batch scope enforces consistency and never accepts derived input cells',()=>{
  const {running,usage}=examples();
  for (const bad of [
    {...running,counters:running.counters.concat(derive(running.counters))},
    {...running,counters:running.counters.slice(1)},
    {...running,counters:running.counters.concat(running.counters[0])},
    {...usage,counters:usage.counters.concat({metric:'weekday',bin:'mon',count:1})},
    {...usage,counters:usage.counters.concat({metric:'gps',bin:'failed',count:65})},
    {...usage,counters:usage.counters.concat({metric:'gps',bin:'failed',count:64},{metric:'gps',bin:'locked',count:64})},
    {...running,counters:running.counters.map(r=>r.metric==='elapsed_duration'?{...r,bin:'1min'}:r)}
  ]) assert.equal(validBatch(bad),false);
});

test('batch cleanup expires reservations and budgets, and quarantines a hot bin',async t=>{
  const f=await setup(t,{},'batch');
  const send=await signedBatch(f,JSON.stringify(examples().running));
  assert.equal((await send()).status,204);
  await f.db.prepare("UPDATE daily_bins SET count=801 WHERE metric='activity'").run();
  const worker=await f.mf.getWorker();
  await worker.scheduled({scheduledTime:Date.now()+3*86400000,cron:'15 3 * * *'});
  assert.equal(await f.db.prepare('SELECT status FROM review_days').first('status'),'quarantined');
  for(const table of ['pilot_spent','batch_budget','accepted_counters']){
    assert.equal(await f.db.prepare('SELECT COUNT(*) n FROM '+table).first('n'),0);
  }
});

test('submission receipts survive new challenges and expire separately from short replay reservations',async t=>{
  const f=await setup(t,{},'batch');
  const {db}=f;
  const encode=id=>JSON.stringify({...examples().running,schema:4,submission:id});
  const id=randomBytes(16).toString('hex');
  const body=encode(id);
  for(const invalid of ['pt-123456789','0'.repeat(33),null,[id]]){
    assert.equal(validBatch(JSON.parse(encode(invalid))),false);
  }
  assert.equal(validBatch({...JSON.parse(body),activityId:'local'}),false);
  const a=await signedBatch(f,body),b=await signedBatch(f,body);
  assert.deepEqual(await Promise.all([a(),b()].map(async result=>(await result).status)),[204,204]);
  assert.equal(await db.prepare('SELECT reports FROM batch_budget').first('reports'),1);
  const receipt=await db.prepare('SELECT * FROM batch_receipts').first();
  assert.deepEqual(Object.keys(receipt).sort(),['digest','expiry_hour']);
  assert.match(receipt.digest,/^[0-9a-f]{64}$/);
  assert.ok(!receipt.digest.includes(id));
  const worker=await f.mf.getWorker();
  const expire=async hours=>worker.scheduled({scheduledTime:Date.now()+hours*3600000,cron:'*/5 * * * *'});
  await expire(167);
  assert.equal(await db.prepare('SELECT count(*) n FROM batch_receipts').first('n'),1);
  await expire(170);
  assert.equal(await db.prepare('SELECT count(*) n FROM batch_receipts').first('n'),0);
});

test('failed counter reservation rolls back a receipt so a later retry can succeed',async t=>{
  const f=await setup(t,{},'batch');
  const {db}=f;
  const body=JSON.stringify({...examples().walking,schema:4,submission:randomBytes(16).toString('hex')});
  await db.prepare("INSERT INTO batch_budget VALUES (date('now'),1000,40000)").run();
  assert.equal((await (await signedBatch(f,body))()).status,429);
  assert.equal(await db.prepare('SELECT count(*) n FROM batch_receipts').first('n'),0);
  await db.prepare('DELETE FROM batch_budget').run();
  assert.equal((await (await signedBatch(f,body))()).status,204);
  assert.equal(await db.prepare('SELECT count(*) n FROM batch_receipts').first('n'),1);
});
