// Offline except for loopback. The pilot hostname is never resolved.
import {execFileSync, spawn} from 'node:child_process';
import {randomBytes,createHmac} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {runInNewContext} from 'node:vm';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const jsc = process.env.JSC_PATH || '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc';
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const cli = 'node_modules/.bin/wrangler';
const batch = process.argv.includes('--batch');
const direct = batch || process.argv.includes('--direct');
const version=batch?'v3':'v2';
const config = ['--config',batch ? 'wrangler.batch.jsonc' : direct ? 'wrangler.direct.jsonc' : 'wrangler.pilot.jsonc'];
const credential = randomBytes(32).toString('hex');
const headers = direct ? {Authorization:'Bearer '+credential,'X-Pacelet-Release':'local-test'} : {};
const reportKey = randomBytes(32).toString('hex');
const read = path => readFileSync(path,'utf8');
mkdirSync('.wrangler',{recursive:true});
const temp = mkdtempSync('.wrangler/auth-check-');
const storage = ['--local','--persist-to',temp,...config];
let dev;
let browser;

const body=batch ? JSON.parse(read('../docs/telemetry-batches.json')).running :
  {schema:2,metric:'weekly_active',bins:{active:1}};
function signer(challenge) {
  // jsSHA's browser UMD build and the same CommonJS sender used in the queue tests.
  return `
    ${read('node_modules/jssha/dist/sha256.js')}
    ;(function() {
      var module = {exports:{}};
      function require(name) {
        if (name === 'jssha/sha256') return globalThis.jsSHA;
        if (name === './report.cjs') return module.exports;
        throw Error(name);
      }
      ${read('pilot/report.cjs')}
      ${read('pilot/phone.cjs')}
      var result;
      function Mock() {
        var headers = {};
        this.open = function(method,url) { this.challenge = url.endsWith('/challenge'); };
        this.setRequestHeader = function(k,v) { headers[k] = v; };
        this.send = function(body) {
          if (this.challenge) {
            this.status = 200;
            this.responseText = ${JSON.stringify(challenge)};
            this.onload();
          } else { result = {headers:headers,body:body}; }
        };
      }
      var send = module.exports.${batch ? 'createBatchTransport' : direct ? 'createDirectTransport' : 'createTransport'}({
        credential:${JSON.stringify(credential)},
        cohort:'local-test',accessId:'local',accessSecret:'fixture',XMLHttpRequest:Mock,
        reportKey:${JSON.stringify(reportKey)}
      });
      send(${JSON.stringify(JSON.stringify(body))},function(){return true;},function(){});
      return result;
    })();`;
}

try {
  for (const args of [['migrations','apply','DB','--force'],['execute','DB','--file','pilot/schema.sql']]) {
    execFileSync(cli,['d1',...args,...storage],{stdio:['ignore','ignore','inherit']});
  }
  const vars = temp+'/.dev.vars';
  const expiresAt=Date.now()+300000;
  const releases={'local-test':{enabled:true,scope:batch?'batch':'usage',expiresAt,credential,reportKey}};
  writeFileSync(vars,[
    direct ? "RELEASES='"+JSON.stringify(releases)+"'" : 'REPORT_KEY='+reportKey,
    'ISSUER_KEY='+randomBytes(32).toString('hex'),
    'EXPIRES_AT_MS='+expiresAt
  ].join('\n'),{mode:0o600});
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  listener.close();
  await once(listener,'close');
  dev=spawn(cli,['dev',...storage,'--ip','127.0.0.1','--port',String(port),
    '--local-upstream','pacelet-pilot.invalid','--upstream-protocol','https',
    '--env-file',vars,'--var','PILOT_ENABLED:true','--log-level','warn'],
    {stdio:['ignore','inherit','inherit'],detached:true});
  const post=(path,init={})=>fetch('http://127.0.0.1:'+port+'/'+version+'/'+path,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),...init
  });
  let response;
  for(let i=0;i<80 && dev.exitCode===null;i++) {
    try { response=await post('challenge'); break; } catch { await wait(200); }
  }
  if (direct) {
    assert.equal(response?.status,401,'missing credential should be refused');
    response=await post('challenge',{headers});
  }
  assert.equal(response?.status,200,'Wrangler challenge failed, HTTP '+response?.status);
  console.log(direct ? 'Worker enforced release authentication on loopback' :
    'Wrangler Access audience accepted on loopback');
  const engines = {node:source=>runInNewContext(source)};
  if(existsSync(jsc)) engines.JavaScriptCore = source => {
    const path=temp+'/test.js';
    writeFileSync(path, source.replace(';(function() {',';var signed = (function() {')+
      '\nprint(JSON.stringify(signed));',{mode:0o600});
    return JSON.parse(execFileSync(jsc,[path],{encoding:'utf8'}));
  };
  if(existsSync(chrome)) {
    browser=await chromium.launch({executablePath:chrome,headless:true});
    const page=await browser.newPage({offline:true});
    engines.Chromium=source=>page.evaluate(source);
  }
  for(const [engine,run] of Object.entries(engines)){
    const challenge=await (await post('challenge',{headers})).text();
    const signed=await run(signer(challenge));
    assert.ok(signed.headers['X-Pacelet-Challenge']===challenge);
    const message = ['pacelet-'+version,'pacelet-pilot.invalid','POST','/'+version+'/report',challenge,signed.body].join('\n');
    const reference = createHmac('sha256',Buffer.from(reportKey,'hex')).update(message).digest('hex');
    assert.ok(reference===signed.headers['X-Pacelet-MAC'],'signature differs from Node');
    assert.equal((await post('report',signed)).status,204);
    assert.equal((await post('report',signed)).status,409);
    console.log(engine+' signed, Worker accepted once and refused replay');
  }
} finally {
  if(browser) await browser.close();
  if(dev && dev.exitCode===null) {
    const closed=once(dev,'exit');
    process.kill(-dev.pid,'SIGINT');
    const timeout=setTimeout(()=>{ if(dev.exitCode===null) process.kill(-dev.pid,'SIGTERM'); },5000);
    await closed;
    clearTimeout(timeout);
  }
  rmSync(temp,{recursive:true,force:true});
}
