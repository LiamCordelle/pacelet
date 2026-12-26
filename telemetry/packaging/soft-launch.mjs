// No device, store upload, real credentials or external network. Bridge XHR to Miniflare.
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {synthetic} from './build.mjs';
import {compilePackage} from './compile.mjs';
import {exercise} from './engines.mjs';
import {verifyWorker,withLocalWorker} from './worker.mjs';

const temp=mkdtempSync(resolve(tmpdir(),'pacelet-soft-launch-'));
try {
  for(const dev of [true,false]){
    const config=synthetic();
    config.host='example-stats.fixture.workers.dev';
    config.cohort=config.cohort.replace('dev-','rel-');
    const {js}=compilePackage(temp,config,dev,'',false,false,true);
    const project=resolve(temp,dev?'pacelet-dev':'pacelet');
    assert.equal(readFileSync(resolve(project,'PRIVACY.md'),'utf8'),
      readFileSync('../docs/telemetry-review/PRIVACY.md','utf8'));
    const policy=JSON.parse(readFileSync(resolve(project,'src/pkjs/privacy.json'),'utf8')).html;
    if(dev) execFileSync('node',[resolve('packaging/consent.mjs'),temp],
      {cwd:resolve(temp,'pacelet-dev'),stdio:'inherit'});
    const start=storage=>exercise(js,'session',{storage});
    const key='paceletUsageChoice';
    for(const old of [null,'2','{"scope":2,"choice":2}','{"scope":3,"choice":2}','1']){
      const session=start(new Map(old?[[key,old]]:[]));
      const choice=old==='1'?1:0;
      assert.equal(session.messages[0].SHARING_CHOICE,choice);
      const html=session.open();
      assert.ok(html.includes('Privacy policy and what we send') && html.includes('No heart rate. No location data.'));
      assert.ok(html.includes(policy));
      for(const phrase of ['anonymous totals indefinitely','fewer than five observations','UK Extension','Contact Developer','withdraw consent',
        '23 months','No heart rate. No location data.','IP address','10-second bands']){
        assert.ok(policy.includes(phrase),phrase);
      }
      assert.ok(html.includes('Contact Developer') && html.includes('GitHub Issues are public.'));
      assert.ok(!/watch invitation|Ask me on my watch|choose More on the watch/i.test(html));
      assert.equal(html.includes('Off (default)'),choice===0);
      session.send({SHARING_CHOICE:2});
      assert.equal(session.messages.at(-1).SHARING_CHOICE,choice);
      session.save(0);
      session.tick();
      assert.equal(session.calls.length,0);
      session.configure(2);
      session.tick();
      assert.equal(session.calls.length,0);
      assert.equal(JSON.parse(session.storage.get(key)).scope,4);
      const next=start(session.storage);
      assert.equal(next.messages[0].SHARING_CHOICE,2);
      next.withdraw();
      const off=start(next.storage);
      assert.equal(off.messages[0].SHARING_CHOICE,1);
      off.save(1);
      off.tick();
      assert.equal(off.calls.length,0);
    }
    console.log('Off by default, old preview ignored, explicit choices survive restart.');
    await withLocalWorker(config,async(mf,db)=>{
      const session=start();
      for(let i=0;i<10;i++) session.save(i%3);
      const original=session.storage.get('pebbleTrackerActivities');
      assert.ok(session.open().includes('>On including recent activities<'));
      session.configure(2);
      session.send({SHARING_CHOICE:3});
      assert.ok(!session.tick());
      const upgrade=start(session.storage);
      assert.ok(!upgrade.tick());
      upgrade.configure(3);
      assert.ok(!upgrade.open().includes('>On including recent activities<'));
      for(let i=0;i<10;i++){
        assert.ok(upgrade.tick());
        for(let j=0;j<2;j++){
          const xhr=upgrade.calls[2*i+j];
          const res=await mf.dispatchFetch(xhr.url,{method:'POST',headers:xhr.headers,body:xhr.body});
          assert.equal(res.status,j?204:200);
          Object.assign(xhr,{status:res.status,responseURL:xhr.url,responseText:await res.text()}).onload();
        }
      }
      assert.equal(upgrade.storage.get('pebbleTrackerActivities'),original);
      assert.ok(JSON.parse(upgrade.storage.get(key)).submissions.every(e=>e.status==='submitted'));
      assert.equal(await db.prepare("SELECT SUM(count) n FROM daily_bins WHERE metric='history_activity'").first('n'),10);
      assert.equal(await db.prepare("SELECT COUNT(*) n FROM daily_bins WHERE metric NOT GLOB 'history_*'").first('n'),0);
      upgrade.withdraw();
      const again=start(upgrade.storage);
      assert.equal(again.messages[0].SHARING_CHOICE,1);
      again.configure(3);
      assert.ok(!again.tick());
      assert.equal(again.calls.length,0);
      console.log('Ten separate history submissions accepted once, no live activity counts.');
    });
    function launch(){
      const session=start();
      session.configure(2);
      session.send({REQUEST_HISTORY:1});
      session.save(1,100);
      assert.ok(session.tick());
      return session;
    }
    await verifyWorker(config,launch);
    await verifyWorker(config,launch,true);
  }
} finally {rmSync(temp,{recursive:true,force:true});}
