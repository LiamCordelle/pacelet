import {createHmac} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright-core';
import {resilience} from './resilience.mjs';
import {verifyWorker} from './worker.mjs';
import {validBatch} from '../src/batch.js';
import {performance} from 'node:perf_hooks';

const jsc=process.env.JSC_PATH || '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc';
const chrome=process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Execute the extracted app entry point, including the real Pebble event wiring.
// The phone API, time, storage and HTTP bridge are all local to this session.
export function exercise(source,mode,expected={}) {
  const noop=()=>{};
  const callbacks={},messages=[],calls=[],timers=new Map(),storage=expected.storage||new Map();
  let page,requestId=0;
  const Pebble={openURL:url=>{page=url;},addEventListener:(key,fn)=>{callbacks[key]=fn;},
    sendAppMessage:(message,ok)=>{messages.push(message);if(ok)ok();}};
  let now=expected.nowMs || 1767607200000,position;
  const Date=class extends globalThis.Date {static now(){return now;}};
  const fix=metres=>({coords:{latitude:51+metres/111195,longitude:-0.123456,accuracy:5}});
  const navigator={platform:'Android',geolocation:{
    watchPosition:fn=>{position=fn;return 1;},clearWatch:noop,getCurrentPosition:fn=>fn(fix(0))
  }};
  const console={log:noop};
  const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;},clearTimeout=fn=>timers.delete(fn);
  const setInterval=noop,clearInterval=noop;
  const tick=(delay=0)=>{
    for(const [fn,ms] of timers)if(ms===delay){timers.delete(fn);now+=ms;fn();return true;}
    return false;
  };
  const send=payload=>callbacks.appmessage({payload});
  const withdraw=()=>callbacks.webviewclosed({response:encodeURIComponent(JSON.stringify({sharingChoice:1}))});
  function XMLHttpRequest(){
    if(expected.failXHR)throw Error('offline');
    this.headers={};
    this.open=(method,url)=>{this.method=method;this.url=url;};
    this.setRequestHeader=(key,value)=>{this.headers[key]=value;};
    this.abort=()=>{this.aborted=true;};
    this.send=body=>{this.body=body;calls.push(this);};
  }
  const start=performance.now();
  eval(source);
  callbacks.ready();
  const startup=performance.now()-start;
  function save(type=1,fixes=3) {
    now+=1000;
    send({REQUEST_GPS:1,GPS_REQUEST_ID:++requestId});
    send({START_ACTIVITY:1,ACTIVITY_TYPE:type});
    for(let i=1;i<=fixes;i++){now+=15000;position(fix(i*50));}
    send({HR_BPM:147});
    send({FINISH_ACTIVITY:1});
    return JSON.parse(storage.get('pebbleTrackerActivities'))[0];
  }
  if(mode==='session')return {nowMs:()=>now,calls,messages,storage,withdraw,tick,timers,send,save,
    configure:sharingChoice=>callbacks.webviewclosed({response:encodeURIComponent(JSON.stringify({sharingChoice}))}),
    open:()=>{callbacks.showConfiguration();return decodeURIComponent(page);}};
  if(calls.length || typeof callbacks.appmessage!=='function')throw Error('Broken app startup');
  if(mode==='ordinary'){
    if(messages[0].USAGE_CHOICE!==0)throw Error('Unexpected ordinary consent');
    send({SHARING_CHOICE:2});
    send({USAGE_CHOICE:2});
  } else {
    if(messages[0].SHARING_CHOICE!==0)throw Error('Missing sharing consent');
    send({USAGE_CHOICE:2});
    send({REQUEST_HISTORY:1});
    if(tick() || calls.length || storage.has('paceletUsageChoice'))throw Error('Preview authorised sharing');
    if(mode==='idle')return {startup};
    const choice=mode==='denied'?1:2;
    send({SHARING_CHOICE:choice});
    if(messages[messages.length-1].SHARING_CHOICE!==choice)throw Error('Consent not acknowledged');
  }
  send({REQUEST_HISTORY:1});
  send({REQUEST_GPS:1,GPS_REQUEST_ID:1});
  send({START_ACTIVITY:1,ACTIVITY_TYPE:1});
  for(let i=1;i<=100;i++){now+=15000;position(fix(i*50));}
  send({HR_BPM:147});
  if(tick() || calls.length)throw Error('Sent before save');
  send({FINISH_ACTIVITY:1});
  if(!storage.has('pebbleTrackerActivities') || calls.length)throw Error('Save failed or synchronous upload');
  const before=performance.now();
  const queued=tick();
  if(mode==='ordinary'||mode==='denied'||mode==='broken'){
    if(calls.length || queued!==(mode==='broken'))throw Error('Unexpected delivery state');
    return {startup};
  }
  if(!queued || calls.length!==1 || calls[0].body!==null)throw Error('Missing challenge request');
  if(mode==='worker')return {calls,withdraw,tick,storage,save};
  const first=calls[0];
  first.status=200;
  first.responseText=first.headers['X-Pacelet-Release']+'.12345678.'+'0'.repeat(32)+'.'+'1'.repeat(64);
  first.onload();
  if(calls.length!==2)throw Error('No signed submission');
  const report=calls[1];
  report.status=204;
  report.onload();
  for(const [i,r] of calls.entries()){
    if(r.method!=='POST'||!r.url.endsWith('.invalid'+expected.paths[i])||
       !/^Bearer [0-9a-f]{64}$/.test(r.headers.Authorization))throw Error('Unexpected request');
  }
  if(tick()||calls.length!==2)throw Error('Extra request');
  return {startup,firstSend:performance.now()-before,body:report.body,signature:report.headers['X-Pacelet-MAC']};
}

function median(values) {
  return values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
}

export async function verify({ordinary,dev,repeat,config,fragment,temp}) {
  const expected={paths:[config.challenge,config.report]};
  function checked(result,mode) {
    if(mode==='dev'){
      const {body,signature}=result;
      const challenge=config.cohort+'.12345678.'+'0'.repeat(32)+'.'+'1'.repeat(64);
      const message=['pacelet-v3',config.host,'POST',config.report,challenge,body].join('\n');
      const mac=createHmac('sha256',Buffer.from(config.reportKey,'hex')).update(message).digest('hex');
      if(!validBatch(JSON.parse(body))||mac!==signature)throw Error('Invalid packaged batch or signature');
    }
    return result;
  }
  const broken=dev.replace(fragment,(fragment[0]==='A'?'B':'A')+fragment.slice(1));
  if(broken===dev)throw Error('Missing packaged fragment');
  const launch=(source=dev)=>runInNewContext('('+exercise.toString()+')(source,"worker")',
    {performance,source},{timeout:5000});
  await verifyWorker(config,launch);
  await verifyWorker(config,()=>launch(repeat));
  await verifyWorker(config,launch,true);
  const browser=await chromium.launch({executablePath:chrome,headless:true});
  try {
    const cases='('+resilience.toString()+')('+exercise.toString()+','+JSON.stringify(dev)+')';
    const count=runInNewContext(cases,{performance},{timeout:20000});
    const suite=temp+'/resilience.js';
    writeFileSync(suite,'print('+cases+');',{mode:0o600});
    const result=spawnSync(jsc,[suite],{encoding:'utf8',timeout:25000});
    if(result.status!==0 || Number(result.stdout.trim())!==count){
      throw Error('JavaScriptCore failure scenarios failed: '+result.stdout.slice(0,150));
    }
    const offline=await browser.newPage({offline:true});
    if(await offline.evaluate(cases)!==count)throw Error('Chromium failure scenario count mismatch');
    await offline.close();
    console.log(count,'failure scenarios passed in Node, JavaScriptCore and Chromium');
    for (const [mode,js] of Object.entries({ordinary,idle:dev,denied:dev,dev,broken})) {
      const script='('+exercise.toString()+')('+[js,mode,expected].map(x=>JSON.stringify(x)).join(',')+')';
      checked(runInNewContext(script,{performance},{timeout:5000}),mode);
      const file=temp+'/check.js';
      writeFileSync(file,'print(JSON.stringify('+script+'));',{mode:0o600});
      const jscRuns=[],chromeRuns=[];
      for (let i=0;i<(mode==='broken'||mode==='denied'?1:5);i++) {
        const out=spawnSync(jsc,['--footprint',file],{encoding:'utf8',timeout:10000});
        if (out.status!==0) throw Error('JavaScriptCore failed in '+mode+': '+out.stderr?.slice(0,160));
        const memory=Number(/Current Footprint:\s+(\d+)/.exec(out.stdout+out.stderr)?.[1]);
        if (!memory) throw Error('Missing JSC footprint');
        jscRuns.push({...checked(JSON.parse(out.stdout.split('\n')[0]),mode),memory});
        const page=await browser.newPage({offline:true});
        const session=await page.context().newCDPSession(page);
        await session.send('Performance.enable');
        const result=checked(await page.evaluate(script),mode);
        const {metrics}=await session.send('Performance.getMetrics');
        chromeRuns.push({...result,memory:metrics.find(m=>m.name==='JSHeapUsedSize').value});
        await page.close();
      }
      if (mode==='broken'||mode==='denied') continue;
      for (const [engine,results] of [['JavaScriptCore footprint',jscRuns],['Chromium JS heap',chromeRuns]]) {
        const metric=k=>median(results.map(r=>r[k]));
        console.log(mode,engine,metric('memory'),'bytes, startup',metric('startup').toFixed(2),'ms',
          mode==='dev'?'first synthetic send '+metric('firstSend').toFixed(2)+' ms':'');
      }
    }
    console.log('Node, JavaScriptCore and Chromium passed startup, consent, signature and corruption checks');
  } finally { await browser.close(); }
}
