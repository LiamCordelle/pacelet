import test from 'node:test';
import assert from 'node:assert/strict';
import {makeClients,checkClients,parkedSecrets,registry} from '../packaging/releases.mjs';
import {compilePackage} from '../packaging/compile.mjs';
import production from '../src/production.js';

test('staging separates issuer, Dev and store and stays closed even with a mistaken flag change',async()=>{
  const clients=makeClients('local-test');
  const secrets=parkedSecrets(clients);
  assert.ok(!JSON.stringify(clients).includes(secrets.ISSUER_KEY));
  assert.equal(secrets.EXPIRES_AT_MS,'0');
  for(const c of Object.values(clients)){
    const send=env=>production.fetch(new Request('https://'+c.host+c.challenge,{method:'POST',
      headers:{'X-Pacelet-Release':c.cohort,Authorization:'Bearer '+c.credential}}),env);
    assert.equal((await send({...secrets,COLLECTION_ENABLED:'false'})).status,404);
    assert.equal((await send({...secrets,COLLECTION_ENABLED:'true'})).status,503);
    assert.equal((await send({...secrets,COLLECTION_ENABLED:'true',EXPIRES_AT_MS:String(Date.now()+60000)})).status,401);
  }
});
test('initial launch is limited to 14 days and excludes the 30-minute Dev audience',()=>{
  const clients=makeClients('local-test');
  const now=Date.now();
  for(const [kind,duration] of [['store',14*86400000],['dev',30*60000]]){
    const window=registry(clients,kind,now);
    const entries=JSON.parse(window.RELEASES);
    assert.equal(+window.EXPIRES_AT_MS,now+duration);
    assert.equal(entries[clients[kind].cohort].expiresAt,now+duration);
    assert.deepEqual(Object.keys(entries).filter(k=>entries[k].enabled),[clients[kind].cohort]);
  }
  assert.throws(()=>registry(clients,'store'));
  assert.throws(()=>registry(clients,'both',now));
});
test('invalid destinations, shared keys and crossed packaging profiles are rejected before build',()=>{
  const clients=makeClients('local-test');
  const {store,dev}=clients;
  assert.throws(()=>makeClients('other.example'));
  assert.throws(()=>makeClients('fixture'));
  assert.throws(()=>checkClients(clients,'wrong'));
  assert.throws(()=>compilePackage('.',store,false,'',false,false,true));
  assert.throws(()=>compilePackage('.',store,false,'',false,false,true,{kind:'dev',host:store.host}));
  dev.credential=store.credential;
  assert.throws(()=>parkedSecrets(clients));
});
