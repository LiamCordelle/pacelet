// Build in throwaway SDK projects. Live targets require the dedicated staging path.
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,cpSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {bundle,checkLayout,scan,seal} from './build.mjs';

const devId='6038A669-EDA3-429E-BF33-0398BCCC0659';
const storeId='4481EF3F-FB7F-4EE1-85C4-5B3E1DBA08B2';

export function compilePackage(temp,config,dev,copy='',simulation=false,device=false,releaseProfile=false,stage=null) {
  if(stage && (!releaseProfile || stage.kind!==(dev?'dev':'store') ||
      config?.host!==stage.host || !/^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(stage.host) ||
      stage.host==='example-stats.fixture.workers.dev')) throw Error('Invalid staged target');
  if(releaseProfile && (simulation || device || !config)) throw Error("Expected release profile build");
  if(device && !(simulation && dev)) throw Error('Device endpoint requires the Dev simulator');
  const sender=(dev || releaseProfile) && !!config;
  if (sender) {
    const version=JSON.parse(readFileSync('../package.json')).version;
    const bins=JSON.parse(readFileSync('../src/pkjs/telemetry_bins.json'));
    if (!bins['app_version/'].includes(version)) {
      throw Error('Add this version to validation.js and regenerate telemetry bins before packaging');
    }
  }
  if (releaseProfile && !stage && config.host!=='example-stats.fixture.workers.dev') {
    throw Error('Use the dedicated staging path for a real destination');
  }
  const profile=releaseProfile?'release':device;
  const envelope=sender && seal(config,profile);
  const generated=sender && bundle(envelope,profile);
  const name=dev?'Pacelet Dev':'Pacelet';
  const uuid=dev?devId:storeId;
  const dir=resolve(temp,dev?'pacelet-dev'+copy:'pacelet');
  if (dev || releaseProfile) {
    // Use the exact watch, privacy page and consent version reviewed in 5B.
    if(simulation) execFileSync('python3',['-B','../tools/prepare_simulation.py',dir]);
    else execFileSync('python3',['-B','-c',
      'import sys; from pathlib import Path; sys.path.insert(0,"../tools"); from preview_consent import prepare; prepare(Path(sys.argv[1]), release_profile=sys.argv[2]=="true", store=sys.argv[3]=="true")',
      dir,String(releaseProfile),String(!dev)]);
  } else {
    mkdirSync(dir);
    for (const path of ['resources','src','wscript','package.json']) {
      cpSync('../'+path,resolve(dir,path),{recursive:true});
    }
  }
  if(sender) {
    for(const [file,code] of Object.entries({...generated.files,release_transport:generated.source})){
      scan(code,config);
      checkLayout(code,envelope);
      writeFileSync(resolve(dir,'src/pkjs/'+file+'.js'),code,{flag:'wx'});
    }
    appendFileSync(resolve(dir,'src/pkjs/usage_scope.js'),
      "\nmodule.exports.transport = require('./release_transport');\n");
  }
  const result=spawnSync('pebble',['build'],{cwd:dir,encoding:'utf8',timeout:120000});
  const log=(result.stdout||'')+(result.stderr||'');
  if(config) scan(log,config);
  if (result.status!==0) throw Error(name+' SDK build failed: '+(result.error?.code || log.slice(-900)));
  const files=readdirSync(resolve(dir,'build')).filter(p=>p.endsWith('.pbw'));
  if (files.length!==1) throw Error('Expected one PBW');
  const dest=dir+'.pbw';
  const raw=execFileSync('python3',['packaging/archive.py',resolve(dir,'build',files[0]),dest,name,uuid,String(sender)],
    {maxBuffer:8*1024*1024});
  if(config) scan(raw,config);
  if (sender) checkLayout(raw,envelope);
  const bytes=readFileSync(dest);
  if(config) scan(bytes,config);
  const js=execFileSync('unzip',['-p',dest,'pebble-js-app.js'],{encoding:'utf8'});
  if (js.includes('Privacy policy and what we send')!==(dev || releaseProfile) ||
      (sender && !generated.parts.every(part=>js.includes(part))) ||
      (!sender && /X-Pacelet-Release|pacelet-v3|secretbox/.test(js))) {
    throw Error('Unexpected telemetry module in '+name);
  }
  console.log(name,uuid,'PBW bytes',bytes.length,'JS bytes',Buffer.byteLength(js));
  return {bytes,js,generated};
}
