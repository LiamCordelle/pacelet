// Private CLI only. Never print API responses, request bodies, keys or account IDs.
import {existsSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const privateConfig=new URL('./wrangler.production.jsonc',import.meta.url);
export const config=JSON.parse(readFileSync(existsSync(privateConfig)?privateConfig:
  new URL('./wrangler.production.example.jsonc',import.meta.url)));
const db=config.d1_databases[0];
const worker='/workers/scripts/'+config.name;
const limits={requests:100000,rowsRead:5000000,rowsWritten:100000,reports:1000,writes:40000};
// Allow an hourly sweep plus 15 minutes of scheduling delay.
export function maintenanceReady(crons){
  return crons.length===2 && crons.includes('0 * * * *') && crons.includes('15 3 * * *');
}
export const summarySQL=`SELECT date('now') AS day,
 COALESCE((SELECT reports FROM batch_budget WHERE day=date('now')),0) AS reports,
 COALESCE((SELECT writes FROM batch_budget WHERE day=date('now')),0) AS writes,
 (SELECT COUNT(*) FROM review_days WHERE status='quarantined') AS quarantined,
 (SELECT COUNT(*) FROM review_days WHERE status='pending' AND day<date('now','-2 days')) AS overdue,
 (SELECT COUNT(*) FROM batch_receipts WHERE expiry_hour<unixepoch()/3600) AS staleReceipts,
 (SELECT COUNT(*) FROM pilot_spent WHERE expiry_minute<unixepoch()/60-75) AS staleChallenges`;

export function client(){
  if(!existsSync(privateConfig) || config.name==='example-stats' ||
     !/^[a-z0-9-]+$/.test(config.name) || db.database_name!==config.name+'-eu')
    throw Error('Private production configuration required');
  const cli=(...args)=>execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args],
    {encoding:'utf8',stdio:'pipe',timeout:30000}).trim();
  const accounts=JSON.parse(cli('whoami','--json')).accounts;
  const id=process.env.CLOUDFLARE_ACCOUNT_ID || (accounts.length===1 && accounts[0].id);
  if(!/^[a-f0-9]{32}$/.test(id) || !accounts.some(a=>a.id===id)) throw Error('Select CLOUDFLARE_ACCOUNT_ID');
  const token=cli('auth','token');
  return async (path,method='GET',body)=>{
    const graph=path==='/graphql';
    const res=await fetch('https://api.cloudflare.com/client/v4'+(graph?'':'/accounts/'+id)+path,{
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      method,body:body && JSON.stringify(graph?{query:body.replace('ACCOUNT',id)}:body),
      redirect:'error',signal:AbortSignal.timeout(15000)});
    const json=await res.json();
    if(!res.ok || (graph?json.errors?.length:!json.success)) throw Error('Cloudflare check failed');
    return graph?json.data.viewer.accounts[0]:json.result;
  };
}

export async function identify(api){
  const settings=await api(worker+'/settings');
  const binding=settings.bindings.find(b=>b.name==='DB' && b.type==='d1');
  if(db.database_name!==config.name+'-eu' ||
     !binding || (binding.database_id || binding.id)!==db.database_id) throw Error('Unexpected target');
  return settings;
}

export async function stop(api,execute=false){
  const settings=await identify(api);
  const registry=settings.bindings.some(b=>b.name==='RELEASES');
  if(!execute) return {dryRun:true,disableRoutes:true,removeReleaseRegistry:registry};
  // Attempt both controls even when one fails. Do not touch retention jobs or D1.
  let failed=false;
  try {await api(worker+'/subdomain','POST',{enabled:false,previews_enabled:false});}
  catch {failed=true;}
  if(registry){
    try {await api(worker+'/secrets/RELEASES','DELETE');}
    catch {failed=true;}
  }
  const after=await identify(api);
  const route=await api(worker+'/subdomain');
  if(failed || route.enabled!==false || route.previews_enabled!==false ||
     after.bindings.some(b=>b.name==='RELEASES')) throw Error('Shutdown unconfirmed');
  return {routesClosed:true,registryAbsent:true,redeployClosedConfig:!disabled(after)};
}

function disabled(s){
  return s.bindings.some(b=>b.name==='COLLECTION_ENABLED' && b.type==='plain_text' && b.text==='false');
}

export function warnings(snapshot,live=false){
  const alerts=[];
  for(const [key,limit] of Object.entries(limits)){
    const n=snapshot[key];
    if(!Number.isSafeInteger(n) || n<0) alerts.push('Unknown '+key);
    else if(n>=limit*0.8) alerts.push(key+' at or above 80%');
  }
  for(const key of ['errors','quarantined','overdue','staleReceipts','staleChallenges']){
    if(snapshot[key]!==0) alerts.push('Check '+key);
  }
  if(snapshot.mode!==(live?'live':'closed')) alerts.push('Unexpected collection or route state');
  if(!snapshot.maintenance) alerts.push('Check schedules');
  if(!snapshot.eu) alerts.push('Check database jurisdiction');
  if(snapshot.logpush!==false || snapshot.tails!==0 || snapshot.observability!==false)
    alerts.push('Verify Logpush, tails, logs and traces');
  if(!Number.isSafeInteger(snapshot.workerRequests)) alerts.push('Unknown Worker traffic');
  else if(snapshot.workerRequests>500+snapshot.reports*5) alerts.push('High Worker traffic compared with reports');
  return alerts;
}

export async function inspect(api,now=new Date().toISOString()){
  const s=await identify(api);
  const day=now.slice(0,10);
  const filter='limit:1,filter:{datetime_geq:"'+day+'T00:00:00Z",datetime_lt:"'+now+'"}';
  const [route,schedules,info,sql,usage]=await Promise.all([
    api(worker+'/subdomain'),api(worker+'/schedules'),api('/d1/database/'+db.database_id),
    api('/d1/database/'+db.database_id+'/query','POST',{sql:summarySQL}),
    api('/graphql','POST','{viewer{accounts(filter:{accountTag:"ACCOUNT"}){'+
      'workersInvocationsAdaptive('+filter+'){sum{requests errors}} '+
      'pacelet:workersInvocationsAdaptive('+filter.replace('filter:{','filter:{scriptName:"'+config.name+'",')+'){sum{requests}} '+
      'd1AnalyticsAdaptiveGroups('+filter+'){sum{rowsRead rowsWritten}}}}}').catch(()=>null)
  ]);
  const row=sql[0].results[0];
  if(!sql[0].success || row.day!==day) throw Error('Retry snapshot after UTC rollover');
  const enabled=s.bindings.some(b=>b.name==='COLLECTION_ENABLED' && b.text==='true');
  const ready=['RELEASES','ISSUER_KEY','DELIVERY_ROUTES','EXPIRES_AT_MS'].every(name=>s.bindings.some(b=>b.name===name));
  const closed=route.enabled===false && disabled(s);
  const live=route.enabled===true && enabled && ready;
  const crons=schedules.schedules.map(x=>x.cron);
  const w=usage?.workersInvocationsAdaptive?.[0]?.sum;
  const d=usage?.d1AnalyticsAdaptiveGroups?.[0]?.sum;
  return {mode:route.previews_enabled!==false?'unexpected':closed?'closed':live?'live':'partial',
    publicRoute:route.enabled,previews:route.previews_enabled,collectionDisabled:disabled(s),
    maintenance:maintenanceReady(crons),
    eu:info.jurisdiction==='eu' && info.name===db.database_name,
    logpush:s.logpush??'unknown',tails:s.tail_consumers?.length??'unknown',
    workerRequests:usage?.pacelet?.[0]?.sum?.requests??null,
    observability:s.observability?.enabled??'unconfirmed',
    requests:w?.requests??null,errors:w?.errors??null,rowsRead:d?.rowsRead??null,rowsWritten:d?.rowsWritten??null,...row};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [command,flag,...extra]=process.argv.slice(2);
  if(extra.length || !(command==='status' && (!flag || flag==='--expect-live') ||
      command==='stop' && (!flag || flag==='--confirm-pacelet'))){
    console.error('Use status [--expect-live] or stop [--confirm-pacelet]');
    process.exitCode=2;
  } else try {
    const api=client();
    if(command==='stop') console.log(await stop(api,flag==='--confirm-pacelet'));
    else {
      const snapshot=await inspect(api);
      console.log(snapshot);
      const alerts=warnings(snapshot,flag==='--expect-live');
      if(alerts.length){console.error(alerts.join('\n'));process.exitCode=1;}
    }
  } catch {
    console.error('Unconfirmed. Check Wrangler login, account, binding and Cloudflare dashboard. Verify shutdown manually if requested.');
    process.exitCode=2;
  }
}
