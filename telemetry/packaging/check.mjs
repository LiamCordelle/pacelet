import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {compilePackage} from './compile.mjs';
import {tmpdir} from 'node:os';
import {synthetic} from './build.mjs';
import {verify} from './engines.mjs';

const temp=mkdtempSync(resolve(tmpdir(),'pacelet-pack-'));
const config=synthetic();

const compile=(dev,copy)=>compilePackage(temp,config,dev,copy);

try {
  const ordinary=compile(false);
  const dev=compile(true);
  const repeat=compile(true,'-repeat');
  for(const candidate of [dev,repeat]){
    const other=candidate===dev?repeat:dev;
    if(candidate.generated.parts.some(part=>other.js.includes(part)||ordinary.js.includes(part))){
      throw Error('Packaging fragment reused across builds');
    }
  }
  console.log('Two Dev builds passed archive checks with distinct fragments.');
  await verify({ordinary:ordinary.js,dev:dev.js,repeat:repeat.js,config,
    fragment:dev.generated.parts[0],temp});
  mkdirSync('../build/phase5c',{recursive:true});
  writeFileSync('../build/phase5c/pacelet-dev.pbw',dev.bytes);
  console.log('Verified Pacelet Dev with synthetic credentials and a reserved .invalid destination.');
} finally {
  rmSync(temp,{recursive:true,force:true});
}
