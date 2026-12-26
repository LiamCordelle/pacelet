// Server-only issuer material is created separately from the two client packages.
import {randomBytes} from 'node:crypto';
import runtime from './sealed.cjs';

const hex=n=>randomBytes(n).toString('hex');
export const initialWindowMs=14*86400000;
export function makeClients(subdomain,worker='example-stats') {
  if(!/^[a-z0-9-]+$/.test(worker)) throw Error('Invalid Worker name');
  if(typeof subdomain!=='string' || !/^[a-z0-9-]+$/.test(subdomain) || subdomain==='fixture')
    throw Error('Invalid account subdomain');
  const host=worker+'.'+subdomain+'.workers.dev';
  const routes={host,challenge:'/'+hex(12),report:'/'+hex(12)};
  const release=()=>({...routes,cohort:'rel-'+hex(12),credential:hex(32),reportKey:hex(32)});
  return {dev:release(),store:release()};
}

export function checkClients({dev,store},host){
  const keys=new Set();
  for(const client of [dev,store]){
    if(!runtime.valid(client,'release') || client.host!==host ||
       client.challenge!==store.challenge || client.report!==store.report)
      throw Error('Unexpected release configuration');
    keys.add(client.credential).add(client.reportKey);
  }
  if(dev.cohort===store.cohort || keys.size!==4) throw Error('Release keys must be independent');
}

// Only one audience can be enabled at a time. Zero is already expired.
export function registry(clients,kind='closed',start=0){
  checkClients(clients,clients.store.host);
  if(!['closed','dev','store'].includes(kind) || !Number.isSafeInteger(start) ||
     (kind==='closed'?start!==0:start<=0)) throw Error('Invalid release window');
  const expiresAt=kind==='closed'?0:start+(kind==='store'?initialWindowMs:30*60000);
  const releases={};
  for(const name of ['dev','store']){
    const {cohort,credential,reportKey}=clients[name];
    const enabled=name===kind;
    releases[cohort]={credential,reportKey,scope:'batch',enabled,expiresAt:enabled?expiresAt:0};
  }
  return {RELEASES:JSON.stringify(releases),EXPIRES_AT_MS:String(expiresAt)};
}

export function parkedSecrets(clients){
  const {host,challenge,report}=clients.store;
  return {...registry(clients),ISSUER_KEY:hex(32),DELIVERY_ROUTES:JSON.stringify({host,challenge,report})};
}
