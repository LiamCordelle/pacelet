// Local maintainer check. Never send deployment values to git or print matches.
import {execFileSync} from 'node:child_process';
import {readFileSync,lstatSync,readlinkSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const git=(...args)=>execFileSync('git',args,{stdio:'pipe',maxBuffer:64*1024*1024});
const paths=(...args)=>git('ls-files','-z',...args).toString().split('\0').filter(Boolean);
const production='telemetry/wrangler.production.jsonc';
const stage='telemetry/.wrangler/staged-release/';
const forbidden=path=>path===production || path.startsWith('telemetry/.wrangler/') || /\.pbw$/i.test(path);
function scan(){
  for(const file of [production,stage+'clients.json',stage+'pacelet-dev.pbw','candidate.pbw'])
    git('check-ignore','-q','--',file);
  const config=JSON.parse(readFileSync(production));
  const clients=JSON.parse(readFileSync(stage+'clients.json'));
  const values=new Set([config.name,config.d1_databases[0].database_id,
    clients.store.host.split('.').slice(1).join('.'),
    ...Object.values(clients).flatMap(c=>Object.values(c))]);
  const patterns=[...values].flatMap(value=>{
    const s=value.replace(/^\//,'');
    return [Buffer.from(s),Buffer.from(Buffer.from(s).toString('base64'))];
  });
  let count=0;
  function check(path,data){
    if(forbidden(path) || patterns.some(p=>Buffer.from(path).includes(p) || data.includes(p)))
      throw Error('Private file or deployment value');
    count++;
  }
  for(const path of paths('--cached','--others','--exclude-standard')){
    if(!existsSync(path)) continue;
    check(path,lstatSync(path).isSymbolicLink()?Buffer.from(readlinkSync(path)):readFileSync(path));
  }
  for(const path of git('diff','--cached','--name-only','--diff-filter=ACMRT','-z')
    .toString().split('\0').filter(Boolean)) check(path,git('show',':'+path));
  console.log('Public tree and staged changes checked. No known private values or PBWs in',count,'entries.');
}
try {scan();} catch {
  console.error('Public tree check failed. Check private inputs, ignored files and staged content before publishing.');
  process.exitCode=1;
}
