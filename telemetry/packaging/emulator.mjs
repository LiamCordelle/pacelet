// Run from telemetry/. No device, Cloudflare credentials or external sender.
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {synthetic} from './build.mjs';
import {compilePackage} from './compile.mjs';
import {withLocalWorker} from './worker.mjs';

const config=synthetic(), origin='https://'+config.host;
const root=mkdtempSync(resolve(tmpdir(),'pacelet-emery-'));
const shots=resolve('../screenshots/emulator/telemetry');
mkdirSync(shots,{recursive:true});
const env={...process.env,PYTHONPATH:resolve('../tools/pypkjs_telemetry'),
  PYTHONDONTWRITEBYTECODE:'1',PACELET_TEST_MAILBOX:root,PACELET_TEST_ORIGIN:origin};
const pebble=(command,...args)=>promisify(execFile)('pebble',[command,'--emulator','emery',...args],{env,timeout:60000});
const stop=()=>execFileSync('pebble',['kill','--force'],{stdio:'ignore',timeout:15000});
const click=button=>pebble('emu-button','click',button);
const shot=name=>pebble('screenshot','--no-open',shots+'/'+name+'.png');
const events=root+'/events';
writeFileSync(events,'');
const log=()=>readFileSync(events,'utf8').trim().split('\n').filter(Boolean);
let failure;
async function until(check,description,ms=7000){
  for(let end=Date.now()+ms;Date.now()<end;){
    if(failure)throw failure;
    if(check())return;
    await wait(100);
  }
  throw Error('Timed out waiting for '+description+'; events '+log().join(', '));
}
async function test(mf,db){
  let mode='normal',calls=[],signed,served=0;
  const dispatch=spec=>mf.dispatchFetch(spec.url,{method:'POST',headers:spec.headers,body:spec.body});
  async function respond(file){
    const spec=JSON.parse(readFileSync(root+'/'+file));
    const challenge=spec.url===origin+config.challenge;
    assert.ok(challenge || spec.url===origin+config.report);
    assert.equal(spec.method,'POST');
    calls.push(challenge?'challenge':'report');
    const reply=value=>{
      writeFileSync(root+'/response.tmp',JSON.stringify(value));
      renameSync(root+'/response.tmp',root+'/'+file.replace('.request','.reply'));
      served++;
    };
    if(mode==='offline')return reply({error:true,status:0});
    if(mode==='reject')spec.headers.Authorization='Bearer invalid';
    const res=await dispatch(spec);
    const status=res.status;
    console.log(mode,challenge?'challenge':'report',status);
    assert.equal(status,mode==='reject'?401:challenge?200:204);
    if(!challenge)signed=spec;
    if((mode==='timeout'&&!challenge) || (mode==='exit'&&challenge))return;
    reply({status,statusText:'',responseText:await res.text(),headers:{}});
  }
  const seen=new Set();
  const poll=setInterval(()=>{
    for(const file of readdirSync(root))if(file.endsWith('.request')&&!seen.has(file)){
      seen.add(file);
      respond(file).catch(err=>{failure=err;});
    }
  },40);
  const count=async()=>await db.prepare('SELECT COALESCE(SUM(reports),0) AS n FROM batch_budget').first('n');
  const event=(label,offset)=>until(()=>log().slice(offset).includes(label),label);
  async function install(){
    const offset=log().length;
    await pebble('install',root+'/pacelet-dev.pbw');
    await event('ready',offset);
    await wait(1700);
  }
  async function choice(n){
    const offset=log().length;
    writeFileSync(root+'/choice'+n,'');
    await event('choice '+n,offset);
    await wait(450);
  }
  async function save(name,first=false){
    mode=name;calls=[];served=0;
    const offset=log().length;
    await click(first?'select':'up');
    await wait(700);
    await click('select');
    await wait(8800);
    await click('up');
    await event('saved 5000',offset);
    if(name==='exit')return;
    await wait(1200);
    await shot(name);
    if(failure)throw failure;
    assert.ok(!log().includes('unexpected-network'));
    console.log(name,'saved',calls.join('+')||'without HTTP');
  }
  async function exitDuringChallenge(){
    // Isolate this pair from any earlier failure scenarios.
    await choice(1);
    await choice(2);
    const before=await count();
    await save('exit',true);
    const offset=log().length;
    await click('back');
    await event('shutdown',offset);
    await wait(1000);
    await shot('exit');
    assert.deepEqual(calls,['challenge']);
    await install();
    assert.deepEqual(calls,['challenge']);
    assert.equal(await count(),before);
    assert.ok(!log().includes('unexpected-network'));
    if(failure)throw failure;
    console.log('No retry on restart alone');
    await save('after-restart',true);
    await until(()=>served===4,'new save and interrupted workout');
    assert.deepEqual(calls,['challenge','report','challenge','report']);
    assert.equal(await count(),before+2);
    console.log('One new save and one interrupted workout counted after restart');
  }
  try{
    await install();
    if(process.argv.includes('--exit-only')){
      await exitDuringChallenge();
      return;
    }
    await choice(1);
    await save('disabled',true);
    assert.deepEqual(calls,[]);
    await choice(2);
    await save('enabled');
    assert.equal(served,2);
    assert.equal(await count(),1);
    assert.equal((await dispatch(signed)).status,409);
    assert.equal(await count(),1);
    console.log('Duplicate rejected');
    await choice(1);
    await save('withdrawn');
    assert.deepEqual(calls,[]);
    await choice(2);
    await save('resumed');
    assert.equal(served,2);
    assert.equal(await count(),2);
    await save('offline');
    assert.deepEqual(calls,['challenge']);
    assert.equal(await count(),2);
    await save('cooldown');
    assert.deepEqual(calls,[]);
    await choice(1);await choice(2);
    await save('timeout');
    await until(()=>log().includes('timeout'),'lost acknowledgement',10000);
    assert.equal(await count(),3);
    assert.deepEqual(calls,['challenge','report']);
    await choice(1);await choice(2);
    await save('reject');
    assert.deepEqual(calls,['challenge']);
    await save('suspended');
    assert.deepEqual(calls,[]);
    assert.equal(await count(),3);
    await install();
    await exitDuringChallenge();
  }finally{clearInterval(poll);}
}

function cleanup(){try{stop();}finally{rmSync(root,{recursive:true,force:true});}}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{cleanup();process.exit(1);});
try{
  compilePackage(root,config,true,'',true);
  stop();
  await withLocalWorker(config,test);
}finally{cleanup();}
