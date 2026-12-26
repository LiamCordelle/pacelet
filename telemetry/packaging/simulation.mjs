import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compilePackage} from './compile.mjs';
import {exercise} from './engines.mjs';
import {synthetic} from './build.mjs';
import {validBatch} from '../src/batch.js';

function check(js,config) {
  const presets=[
    [0,'walking',3,1800,'pace','10:00-10:09/km'],
    [1,'running',5,1425,'pace','4:40-4:49/km'],
    [2,'cycling',20,3000,'speed','24kmh']
  ];
  for(const [type,activity,km,seconds,metric,bin] of presets) {
    const {send,tick,calls,storage,withdraw}=exercise(js,'session');
    function save(id) {
      send({REQUEST_GPS:1,GPS_REQUEST_ID:id});
      send({START_ACTIVITY:1,ACTIVITY_TYPE:type});
      send({HR_BPM:147});
      send({FINISH_ACTIVITY:1});
      tick();
      const a=JSON.parse(storage.get('paceletSimV1:pebbleTrackerActivities'))[0];
      assert.equal(a.distanceM,km*1000);
      assert.equal(a.movingTimeS,seconds);
      assert.equal(a.hrSamples.length,0);
      assert.ok([...storage.keys()].every(k=>k.startsWith('paceletSimV1:')));
    }
    save(1);
    assert.equal(calls.length,0);
    send({SHARING_CHOICE:2});
    tick();
    assert.equal(calls.length,0);
    save(2);
    if(!config) {
      assert.equal(calls.length,0);
      continue;
    }
    assert.equal(calls.length,1);
    const first=calls[0];
    assert.ok(first.url==='https://'+config.host+config.challenge);
    first.status=200;
    first.responseText=config.cohort+'.12345678.'+'0'.repeat(32)+'.'+'1'.repeat(64);
    first.onload();
    assert.equal(calls.length,2);
    assert.ok(calls[1].url==='https://'+config.host+config.report);
    const batch=JSON.parse(calls[1].body);
    assert.ok(validBatch(batch));
    const metrics=batch.counters.filter(c=>['distance','pace','speed'].includes(c.metric));
    assert.deepEqual(metrics,[
      {activity,metric:'distance',bin:km+'km',count:1},
      {activity,metric,bin,count:1}
    ]);
    console.log(activity,km+'km',bin);
    calls[1].status=204;
    calls[1].onload();
    withdraw();
    save(3);
    assert.equal(calls.length,2);
  }
}

export function buildSimulation(config=synthetic(),device=false) {
  const temp=mkdtempSync(resolve(tmpdir(),'pacelet-sim-'));
  try {
    let {bytes,js}=compilePackage(temp,config,true,'',true,device);
    check(js,config);
    if(!device) {
      // Never ship even a DNS lookup to a reserved hostname for offline use.
      ({bytes,js}=compilePackage(temp,null,true,'-offline',true));
      check(js,null);
    }
    const path=resolve('../build/phase5e',device?'pacelet-dev.pbw':'pacelet-dev-offline.pbw');
    mkdirSync(resolve('../build/phase5e'),{recursive:true});
    writeFileSync(path,bytes,{mode:0o600});
    return path;
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) console.log(buildSimulation());
