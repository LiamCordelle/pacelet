// Store-only launch. Run after explicit approval and verification of the private archive.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {client,config,identify} from '../operations.mjs';
import {registry,checkClients} from './releases.mjs';

process.umask(0o077);
const dir='.wrangler/staged-release/';
const version=JSON.parse(readFileSync('../package.json')).version;
const worker='/workers/scripts/'+config.name;
const check=value=>{if(!value)throw Error('Check failed');};
const cli=(args,logs)=>execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args],
  {env:{...process.env,WRANGLER_LOG_PATH:logs,WRANGLER_SEND_METRICS:'false'},stdio:'pipe',timeout:90000});
let step='approval and archive verification';
async function main(){
  check(process.argv[2]==='--activate-store-'+version && process.argv.length===3);
  check(/^[a-f0-9]{32}$/.test(process.env.CLOUDFLARE_ACCOUNT_ID));
  const file=dir+'pacelet-'+version+'.pbw';
  const digest=createHash('sha256').update(readFileSync(file)).digest('hex');
  check(readFileSync(file+'.sha256','utf8').split(' ')[0]===digest);
  const info=JSON.parse(execFileSync('unzip',['-p',file,'appinfo.json'],{stdio:'pipe'}));
  check(info.versionLabel===version && info.displayName==='Pacelet' &&
    info.uuid.toUpperCase()==='4481EF3F-FB7F-4EE1-85C4-5B3E1DBA08B2');
  const clients=JSON.parse(readFileSync(dir+'clients.json'));
  const api=client();
  step='closed deployment verification';
  check(config.workers_dev===false && config.preview_urls===false && config.observability.enabled===false &&
    config.observability.logs.enabled===false && config.observability.traces.enabled===false);
  const host=config.name+'.'+(await api('/workers/subdomain')).subdomain+'.workers.dev';
  checkClients(clients,host);
  const route=()=>api(worker+'/subdomain');
  const toggle=enabled=>api(worker+'/subdomain','POST',{enabled,previews_enabled:false});
  async function verify(enabled,open){
    const s=await identify(api),r=await route();
    check(s.bindings.some(b=>b.name==='COLLECTION_ENABLED' && b.text===String(enabled)));
    check(['RELEASES','ISSUER_KEY','DELIVERY_ROUTES','EXPIRES_AT_MS'].every(name=>
      s.bindings.some(b=>b.type==='secret_text' && b.name===name)));
    check(s.logpush===false && s.tail_consumers?.length===0 && !s.observability?.enabled);
    check(r.enabled===open && r.previews_enabled===false);
  }
  await verify(false,false);
  check(!(await api('/workers/domains')).some(d=>d.service===config.name));
  check((await api('/d1/database/'+config.d1_databases[0].database_id)).jurisdiction==='eu');
  const logs=mkdtempSync(join(tmpdir(),'pacelet-start-'));
  const secrets=join(logs,'release.json');
  const release=registry(clients,'store',Date.now());
  const deploy=['deploy','-c','wrangler.production.jsonc'];
  try{
    step='applying store-only release window';
    writeFileSync(secrets,JSON.stringify(release),{mode:0o600,flag:'wx'});
    cli([...deploy,'--var','COLLECTION_ENABLED:true','--secrets-file',secrets],logs);
    await verify(true,false);
    step='opening production route';
    await toggle(true);
    await verify(true,true);
    step='checking challenge only';
    async function probe(c){
      const r=await fetch('https://'+host+c.challenge,{method:'POST',redirect:'error',
        headers:{'X-Pacelet-Release':c.cohort,Authorization:'Bearer '+c.credential},
        signal:AbortSignal.timeout(8000)});
      console.log(c===clients.dev?'Dev':'Store','challenge status',r.status,'content type',r.headers.get('content-type')?.split(';')[0]);
      return c===clients.dev?r.status===401:r.status===200 && (await r.text()).startsWith(c.cohort+'.');
    }
    let ready=false;
    for(let i=0;i<8 && !ready;i++){
      await wait(3000);
      try{ready=await probe(clients.store) && await probe(clients.dev);}catch(e){
        console.log('Challenge connection',e.name,String(e.cause?.code || 'unknown').slice(0,32));
      }
    }
    check(ready);
    console.log('Store challenge accepted. Dev denied. No report submitted. Credential expiry UTC',
      new Date(+release.EXPIRES_AT_MS).toISOString());
  }catch(error){
    const failure=step;
    step='rollback after '+failure;
    try{await toggle(false);}catch{}
    cli(deploy,logs);
    await verify(false,false);
    step=failure+' (rolled back to closed)';
    throw error;
  }finally{rmSync(logs,{recursive:true,force:true});}
}
main().catch(()=>{console.error('Stopped at '+step);process.exitCode=1;});
