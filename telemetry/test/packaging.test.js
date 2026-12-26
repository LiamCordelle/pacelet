import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {synthetic,seal,bundle,scan,checkLayout} from '../packaging/build.mjs';
import {examples} from '../pilot/batches.mjs';
import runtime from '../packaging/sealed.cjs';

test('each package wraps the same fixture differently and contains no clear endpoints',()=>{
  const config=synthetic();
  const first=seal(config), second=seal(config);
  for (const field of ['key','nonce','data']) assert.ok(first[field]!==second[field]);
  const built=bundle(first);
  const js=[built.source,...Object.values(built.files)].join('\n');
  assert.equal(Object.keys(built.files).length,4);
  assert.ok(built.parts.every(part=>part.length<=12));
  assert.doesNotMatch(js,/reportKey|credential|cohort|challengeHeader|macHeader/);
  checkLayout(js,first);
  for(const value of Object.values(first))assert.throws(()=>checkLayout(value,first));
  assert.notDeepEqual(built.parts,bundle(first).parts);
  scan(js,config);
  assert.doesNotMatch(js,/sourceMappingURL|workers\.dev|\/v[23]\/(challenge|report)|CF-Access-/);
  for (const value of Object.values(config)) {
    assert.throws(()=>scan('prefix '+value,config),/configuration value/);
  }
  assert.throws(()=>scan(Buffer.from(config.reportKey,'hex'),config));
});

test('rejects an incomplete or live release and any server-only fields',()=>{
  const config=synthetic();
  for (const field of Object.keys(config)) {
    const copy={...config};
    delete copy[field];
    assert.throws(()=>seal(copy));
  }
  for (const replacement of [{issuerKey:'forbidden'},{host:'example.com'},
    {report:config.challenge},{credential:config.reportKey},{cohort:'bad\nheader'}]) {
    assert.throws(()=>seal({...config,...replacement}));
  }
});

test('no decryption before permission, no request after corruption or missing configuration',()=>{
  let reads=0, attempts=0;
  function XHR(){ attempts++; }
  runtime.sealed(()=>{reads++;})('body',()=>false,()=>{},XHR);
  assert.equal(reads,0);
  const envelope=seal(synthetic());
  for (const entry of [null,{},...['key','nonce','data'].map(field=>{
    const bytes=Buffer.from(envelope[field],'base64');
    bytes[0]^=1;
    return {...envelope,[field]:bytes.toString('base64')};
  })]) {
    let result;
    runtime.sealed(()=>[entry.key,entry.nonce,entry.data])('body',()=>true,code=>{result=code;},XHR);
    assert.equal(result,0);
  }
  assert.equal(attempts,0);
});

function packagedSender(config){
  const module={exports:{}};
  const built=bundle(seal(config));
  let loads=0;
  runInNewContext(built.source,{module,require(name){
    loads++;
    const part={exports:{}};
    runInNewContext(built.files[name.slice(2)],{module:part});
    return part.exports;
  }});
  return {send:module.exports,loads:()=>loads};
}

test('minified sender uses both sealed destinations and authenticates the exact signed payload',()=>{
  const config=synthetic();
  const {send,loads}=packagedSender(config);
  const requests=[];
  const body=JSON.stringify(examples().running);
  const challenge=config.cohort+'.12345678.'+'a'.repeat(32)+'.'+'b'.repeat(64);
  function Mock() {
    this.headers={};
    this.open=(method,url)=>{this.method=method;this.url=url;};
    this.setRequestHeader=(name,value)=>{this.headers[name]=value;};
    this.send=data=>{this.body=data;requests.push(this);};
  }
  let result, consent=true;
  const start=()=>send(body,()=>consent,code=>{result=code;},Mock);
  const respond=(request,status,url=request.url)=>{
    request.status=status;
    request.responseText=challenge;
    request.responseURL=url;
    request.onload();
  };
  consent=false;
  start();
  assert.equal(loads(),0);
  consent=true;
  start();
  assert.equal(loads(),4);
  respond(requests[0],200);
  respond(requests[1],204);
  assert.equal(result,204);
  assert.equal(requests.length,2);
  for (const [index,path] of [config.challenge,config.report].entries()) {
    const r=requests[index];
    assert.ok(r.url==='https://'+config.host+path && r.method==='POST');
    assert.ok(r.headers.Authorization==='Bearer '+config.credential);
    assert.ok(r.headers['X-Pacelet-Release']===config.cohort);
    assert.equal(r.body,index===0?null:body);
  }
  const message=['pacelet-v3',config.host,'POST',config.report,challenge,body].join('\n');
  assert.ok(requests[1].headers['X-Pacelet-MAC']===
    createHmac('sha256',Buffer.from(config.reportKey,'hex')).update(message).digest('hex'));
  start();
  respond(requests[2],200,'https://elsewhere.invalid');
  assert.equal(result,403);
  assert.equal(requests.length,3);
  start();
  consent=false;
  respond(requests[3],200);
  assert.equal(result,0);
  assert.equal(requests.length,4);
});

test('an empty 204 challenge cannot acknowledge an unsent report',()=>{
  const {send}=packagedSender(synthetic());
  const calls=[],results=[];
  function Mock(){
    this.open=this.setRequestHeader=()=>{};
    this.send=body=>calls.push({xhr:this,body});
  }
  send(JSON.stringify(examples().running),()=>true,status=>results.push(status),Mock);
  const xhr=calls[0].xhr;
  Object.assign(xhr,{status:204,responseText:''}).onload();
  xhr.ontimeout();
  assert.equal(calls.length,1);
  assert.equal(calls[0].body,null);
  assert.deepEqual(results,[0]);
});
