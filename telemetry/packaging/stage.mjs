// Prepare only. No operation in this script can turn on collection or open a route.
import {execFileSync} from 'node:child_process';
import {createHmac,createHash} from 'node:crypto';
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {client,identify,config,maintenanceReady} from '../operations.mjs';
import {checkClients,makeClients,parkedSecrets} from './releases.mjs';
import {compilePackage} from './compile.mjs';
import {exercise} from './engines.mjs';
import {validBatch} from '../src/batch.js';

const dir='.wrangler/staged-release';
const names={dev:'pacelet-dev.pbw',store:'pacelet-store-candidate.pbw'};
const keys=['DELIVERY_ROUTES','EXPIRES_AT_MS','ISSUER_KEY','RELEASES'];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=condition=>{if(!condition) throw Error('Check failed');};
const fresh=(name,bytes)=>writeFileSync(dir+'/'+name,bytes,{flag:'wx',mode:0o600});
const read=name=>{
  const path=dir+'/'+name, file=lstatSync(path);
  check(file.isFile() && !(file.mode&0o077) && file.uid===process.getuid());
  return readFileSync(path);
};
let step='preflight';

async function closed(api,provisioned){
  const s=await identify(api);
  const worker='/workers/scripts/'+config.name;
  const database=s.bindings.find(b=>b.name==='DB');
  const [route,domains,db,subdomain,schedules]=await Promise.all([
    api(worker+'/subdomain'),api('/workers/domains'),api('/d1/database/'+database.database_id),
    api('/workers/subdomain'),api(worker+'/schedules')]);
  check(db.jurisdiction==='eu' && db.name===config.d1_databases[0].database_name);
  check(s.bindings.some(b=>b.name==='COLLECTION_ENABLED' && b.text==='false'));
  check(route.enabled===false && route.previews_enabled===false &&
    !domains.some(d=>d.service===config.name));
  check(s.logpush===false && s.tail_consumers?.length===0 &&
    !s.observability?.enabled && !s.observability?.logs?.enabled && !s.observability?.traces?.enabled);
  check(maintenanceReady(schedules.schedules.map(x=>x.cron)));
  const actual=s.bindings.filter(b=>b.type==='secret_text').map(b=>b.name).sort();
  check(JSON.stringify(actual)===JSON.stringify(provisioned?keys:[]));
  check(provisioned || s.bindings.every(b=>!keys.includes(b.name)));
  return subdomain.subdomain;
}

// Exercise the actual extracted app with intercepted XHR, never an external workout.
function verifyPackage(js,c,archived=false){
  const phone=exercise(js,'session');
  const html=phone.open();
  // Previously staged, checksum-verified soft-launch archives have no invitation.
  const legacy=archived && html.includes('Off (default)');
  check(html.includes('anonymous totals indefinitely') && (legacy || html.includes('Ask me on my watch')));
  if(legacy) phone.send({SHARING_CHOICE:2});
  phone.save(0);
  phone.tick();
  check(phone.calls.length===0);
  if(legacy) phone.configure(2);
  else {
    phone.send({SHARING_CHOICE:2});
    check(phone.messages.at(-1).SHARING_CHOICE===2);
    phone.tick();
    check(phone.calls.length===0);
  }
  phone.save(1,100);
  check(phone.tick() && phone.calls.length===1);
  const nonce=c.cohort+'.12345678.'+'0'.repeat(32)+'.'+'1'.repeat(64);
  Object.assign(phone.calls[0],{status:200,responseText:nonce}).onload();
  check(phone.calls.length===2);
  for(const [index,path] of [c.challenge,c.report].entries()){
    const req=phone.calls[index];
    check(req.method==='POST' && req.url==='https://'+c.host+path &&
      req.headers.Authorization==='Bearer '+c.credential && req.headers['X-Pacelet-Release']===c.cohort);
  }
  const second=phone.calls[1],body=JSON.parse(second.body);
  check(body.schema===4 && validBatch(body) && second.headers['X-Pacelet-Challenge']===nonce);
  check(second.headers['X-Pacelet-MAC']===createHmac('sha256',Buffer.from(c.reportKey,'hex'))
    .update(['pacelet-v3',c.host,'POST',c.report,nonce,second.body].join('\n')).digest('hex'));
  Object.assign(second,{status:204}).onload();
  phone.withdraw();
  phone.save(2);
  phone.tick();
  check(phone.calls.length===2);
}

async function main(){
  process.umask(0o077);
  const [action,...extra]=process.argv.slice(2);
  check(['prepare','provision-closed','verify','build-store','build-update'].includes(action) && extra.length===0);
  check(lstatSync('.wrangler').isDirectory());
  execFileSync('git',['check-ignore','-q',dir+'/clients.json'],{stdio:'pipe'});
  const api=client();
  // An incremental package reuses the store client during its existing
  // window. No secret provisioning, expiry change or deployment here.
  const update=action==='build-update';
  const suffix=update && process.env.PACELET_BUILD_ID || '';
  check(!suffix || /^[a-f0-9]{16}$/.test(suffix));
  const subdomain=update?(await api('/workers/subdomain')).subdomain:
    await closed(api,action==='verify' || action==='build-store');
  if(update){
    const s=await identify(api);
    const schedules=await api('/workers/scripts/'+config.name+'/schedules');
    check(maintenanceReady(schedules.schedules.map(x=>x.cron)));
    const route=await api('/workers/scripts/'+config.name+'/subdomain');
    check(route.enabled && !route.previews_enabled && s.logpush===false && s.tail_consumers?.length===0);
    check(s.bindings.some(b=>b.name==='COLLECTION_ENABLED' && b.text==='true'));
    check(keys.every(name=>s.bindings.some(b=>b.name===name && b.type==='secret_text')));
  }
  const host=config.name+'.'+subdomain+'.workers.dev';
  if(action==='prepare'){
    step='creating a new private staging directory';
    mkdirSync(dir,{mode:0o700});
    const clients=makeClients(subdomain,config.name);
    checkClients(clients,host);
    const artifacts={};
    const temp=mkdtempSync(resolve(tmpdir(),'pacelet-stage-'));
    try{
      for(const [kind,file] of Object.entries(names)){
        step='building '+kind;
        const {bytes,js}=compilePackage(temp,clients[kind],kind==='dev','',false,false,true,{kind,host});
        step='offline delivery check for '+kind;
        verifyPackage(js,clients[kind]);
        artifacts[file]=hash(bytes);
        fresh(file,bytes);
      }
      fresh('clients.json',JSON.stringify(clients));
      fresh('checksums.json',JSON.stringify(artifacts));
    } finally {rmSync(temp,{recursive:true,force:true});}
    console.log('Staged private candidates with distinct keys. Offline opt-in, signature and withdrawal passed.');
    return;
  }
  step='checking staged artifacts';
  const root=lstatSync(dir);
  check(root.isDirectory() && root.uid===process.getuid() && !(root.mode&0o077));
  const clients=JSON.parse(read('clients.json'));
  checkClients(clients,host);
  const hashes=JSON.parse(read('checksums.json'));
  for(const [kind,file] of Object.entries(names)){
    check(hash(read(file))===hashes[file]);
    verifyPackage(execFileSync('unzip',['-p',dir+'/'+file,'pebble-js-app.js'],{encoding:'utf8',stdio:'pipe'}),clients[kind],true);
  }
  if(update || action==='build-store'){
    step='building the final store archive';
    const version=JSON.parse(readFileSync('../package.json')).version;
    check(/^\d+\.\d+\.\d+$/.test(version));
    const temp=mkdtempSync(resolve(tmpdir(),'pacelet-release-'));
    try{
      const {bytes,js}=compilePackage(temp,clients.store,false,'',false,false,true,{kind:'store',host});
      verifyPackage(js,clients.store);
      check(readFileSync(resolve(temp,'pacelet/PRIVACY.md'),'utf8')===
        readFileSync('../docs/telemetry-review/PRIVACY.md','utf8'));
      check(!js.includes('Save test') && js.includes(version));
      if(update){
        const session=exercise(js,'session');
        session.save(1,100);
        check(session.open().includes('>On including recent activities<'));
        session.configure(3);
        check(session.tick() && session.calls.length===1);
        const nonce=clients.store.cohort+'.12345678.'+'0'.repeat(32)+'.'+'1'.repeat(64);
        Object.assign(session.calls[0],{status:200,responseText:nonce}).onload();
        const body=JSON.parse(session.calls[1].body);
        check(validBatch(body) && body.counters.every(row=>row.metric.startsWith('history_')));
      }
      const file='pacelet-'+version+(suffix?'-'+suffix:'')+'.pbw';
      fresh(file,bytes);
      fresh(file+'.sha256',hash(bytes)+'  '+file+'\n');
      console.log('Verified store package:',file,hash(bytes));
    } finally {rmSync(temp,{recursive:true,force:true});}
  }
  if(action==='provision-closed'){
    step='checking the explicit Wrangler account';
    check(/^[a-f0-9]{32}$/.test(process.env.CLOUDFLARE_ACCOUNT_ID));
    step='writing disabled secrets';
    const logs=mkdtempSync(resolve(tmpdir(),'pacelet-private-log-'));
    try{
      execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','secret','bulk',
        '--name',config.name,'-c','wrangler.production.jsonc'],{
        env:{...process.env,WRANGLER_LOG_PATH:logs,WRANGLER_SEND_METRICS:'false'},
        input:JSON.stringify(parkedSecrets(clients)),stdio:'pipe',timeout:90000});
    } finally {rmSync(logs,{recursive:true,force:true});}
    step='verifying disabled secrets and routes';
    check(await closed(api,true)===subdomain);
  }
  if(update) return;
  console.log('Both package checks passed. Four secret bindings present. Collection, public and preview routes off.');
}
main().catch(()=>{
  console.error('Staging stopped at '+step+'. Inspect state before retrying. No activation requested.');
  process.exitCode=1;
});
