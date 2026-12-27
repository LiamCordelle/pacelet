// Routine store updates during an existing, live collection window.
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {client, config, inspect} from '../telemetry/operations.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
Object.assign(process.env, {WRANGLER_HIDE_BANNER:'true', WRANGLER_SEND_METRICS:'false',
  WRANGLER_NO_SKILLS_UPDATE_PROMPTS:'true', NO_COLOR:'1', CI:'true'});
const [mode,version,...extra] = process.argv.slice(2);
const tag = 'v'+version;
const notes = 'store-assets/release-notes-'+version+'.txt';
const validator = 'telemetry/src/validation.js';
const manifest = JSON.parse(read('package.json'));
const worker = {cwd:'telemetry'};
const buildId = randomBytes(8).toString('hex');
const pbw = 'telemetry/.wrangler/staged-release/pacelet-'+version+'-'+buildId+'.pbw';
const node = process.execPath;

function read(path) { return readFileSync(path,'utf8'); }
function check(ok, message) { if (!ok) throw Error(message); }
function run(cmd,args,options={}) {
  return execFileSync(cmd,args,{encoding:'utf8',stdio:'pipe',maxBuffer:16*1024*1024,...options}) || '';
}
const git = (...args) => run('git',args).trim();
function addVersion(source) {
  return source.replace(/app_version: \[([^\]]+)\]/, (_,items) => {
    check(!items.includes("'"+version+"'"),'Version already registered');
    return "app_version: ["+items+", '"+version+"']";
  });
}
function prepare() {
  const log = read('CHANGELOG.md');
  const header = '## [Unreleased]';
  const changes = log.split(header)[1]?.split('\n## [')[0].trim();
  check(changes && !log.includes('## ['+version+']'),'Write Unreleased changes first');
  check(read(notes).trim(),'Missing store notes');
  const old = manifest.version;
  const [a,b,c] = old.split('.').map(Number);
  check([a+'.'+b+'.'+(c+1),a+'.'+(b+1)+'.0',(a+1)+'.0.0'].includes(version),'Expected next SemVer');
  const source = addVersion(read(validator));
  check(source.includes("'"+version+"'"),'Cannot find version list');
  const date = new Date().toLocaleDateString('sv-SE');
  writeFileSync(validator,source);
  writeFileSync('package.json',read('package.json').replace('"version": "'+old+'"','"version": "'+version+'"'));
  writeFileSync('CHANGELOG.md',log.replace(header,header+'\n\n## ['+version+'] - '+date));
  run(node,['tools/build_telemetry_bins.mjs']);
  writeFileSync('docs/telemetry-examples.json',run(node,['tools/preview_telemetry.js']));
  writeFileSync('docs/telemetry-batches.json',run(node,['pilot/batches.mjs'],worker));
  console.log('Prepared',tag,'for review and commit.');
}
function verifySource() {
  check(manifest.version===version && read(notes).trim() &&
    read('CHANGELOG.md').includes('## ['+version+'] - '),'Version, notes or changelog missing');
  check(git('branch','--show-current')==='main' &&
    git('remote','get-url','--push','origin').match(/^(https:\/\/github.com\/|git@github.com:)LiamCordelle\/pacelet(\.git)?$/i),
    'Expected Pacelet main and origin');
  const previous = git('describe','--tags','--abbrev=0','--match','v[0-9]*','HEAD');
  check(!git('tag','-l',tag) && !git('ls-remote','origin','refs/tags/'+tag),'Tag already exists');
  check(git('diff','--name-only',previous,'--','telemetry/src','telemetry/migrations')===validator &&
    read(validator)===addVersion(run('git',['show',previous+':'+validator])),
    'Worker changes exceed a version addition. Review separately.');
  const remote = git('ls-remote','origin','refs/heads/main').split(/\s/)[0];
  git('merge-base','--is-ancestor',remote,'HEAD');
}
async function live(api) {
  const s = await inspect(api);
  // /settings may omit observability. /script-settings returns null for
  // an unset configuration. Version deployments must preserve that state.
  const settings = await api('/workers/scripts/'+config.name+'/script-settings');
  const obs = settings.observability;
  check(settings.logpush===false && (settings.tail_consumers===null || settings.tail_consumers?.length===0) &&
    (obs===null || (obs?.enabled===false && !obs.logs?.enabled && !obs.traces?.enabled)) &&
    config.observability.enabled===false && config.preview_urls===false,'Unexpected logging settings');
  check(s.mode==='live' && s.maintenance && s.eu && !s.logpush && s.tails===0 &&
    s.observability!==true,'Unexpected production state');
  // A live route alone does not prove the existing store credential is in date.
  const {store} = JSON.parse(read('telemetry/.wrangler/staged-release/clients.json'));
  const response = await fetch('https://'+store.host+store.challenge,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{'X-Pacelet-Release':store.cohort,Authorization:'Bearer '+store.credential}
  });
  check(response.status===200 && (await response.text()).startsWith(store.cohort+'.'),
    'Store challenge unavailable or expired');
  return JSON.stringify(obs);
}
function wrangler(...args) {
  return run(node,['node_modules/wrangler/bin/wrangler.js','versions',...args,
    '-c','wrangler.production.jsonc'],worker);
}
function verifyPackage() {
  const info = JSON.parse(run('unzip',['-p',pbw,'appinfo.json']));
  check(info.displayName==='Pacelet' && info.uuid.toUpperCase()==='4481EF3F-FB7F-4EE1-85C4-5B3E1DBA08B2' &&
    info.versionLabel===version && info.targetPlatforms.join(',')==='emery','Wrong package identity');
  check(createHash('sha256').update(readFileSync(pbw)).digest('hex')===read(pbw+'.sha256').split(' ')[0],
    'Store archive checksum mismatch');
}
let step = 'checking release inputs';
async function release() {
  check(process.versions.node.split('.')[0]==='24','Use Node 24');
  check(['--prepare','--check','--publish'].includes(mode) && /^\d+\.\d+\.\d+$/.test(version) && !extra.length,
    'Usage: npm run release -- --prepare|--check|--publish X.Y.Z');
  if (mode==='--prepare') return prepare();
  const publish = mode==='--publish';
  const head = git('rev-parse','HEAD');
  function clean() {
    if (publish) check(!git('status','--porcelain') && git('rev-parse','HEAD')===head,'Expected a clean, unchanged commit');
  }
  clean();
  verifySource();
  step='running tests and public source scan';
  for (const opts of [{},worker]) {
    const result=run('npm',['test'],opts);
    console.log(opts.cwd || 'Pacelet',result.match(/pass (\d+)/)?.[1] || result.match(/^ok -/gm)?.length,'tests passed');
  }
  run('npm',['run','public:check'],{...worker,stdio:'inherit'});
  step='building Emery and checking renders';
  run('pebble',['build']);
  run('npm',['run','screenshots:png','--','--output','build/release-preview']);
  step='staging verified store package';
  run(node,['packaging/stage.mjs','build-update'],{...worker,stdio:'inherit',
    env:{...process.env,PACELET_BUILD_ID:buildId}});
  verifyPackage();
  step='checking Cloudflare';
  process.chdir('telemetry');
  let api;
  try { api=client(); } finally { process.chdir('..'); }
  const logging = await live(api);
  const upload=['upload','--keep-vars','--var','COLLECTION_ENABLED:true','--message','Accept Pacelet '+version];
  wrangler(...upload,'--dry-run');
  console.log('Live checks and Worker dry run passed.');
  if (!publish) return;
  clean();
  step='uploading Worker version';
  const id=wrangler(...upload).match(/Worker Version ID:\s*([a-f0-9-]{36})/i)?.[1];
  check(id,'No Worker version ID');
  step='deploying Worker version';
  wrangler('deploy',id+'@100%','--yes');
  const deployments=await api('/workers/scripts/'+config.name+'/deployments');
  check(deployments.deployments[0].versions.some(v=>v.version_id===id && v.percentage===100),
    'Unexpected live Worker version');
  check(await live(api)===logging,'Logging settings changed');
  console.log('Worker version deployed and verified.');
  clean();
  step='pushing and verifying main and the annotated release tag';
  git('tag','-a',tag,head,'-m','Pacelet '+version);
  const tagRef='refs/tags/'+tag;
  git('push','--atomic','origin',head+':refs/heads/main',tagRef);
  const refs=git('ls-remote','origin','refs/heads/main',tagRef,tagRef+'^{}').split('\n');
  check(refs.includes(head+'\trefs/heads/main') &&
    refs.includes(git('rev-parse',tagRef)+'\t'+tagRef) &&
    refs.includes(head+'\t'+tagRef+'^{}'),'Remote release refs do not match');
  clean();
  verifyPackage();
  step='publishing store package (check the dashboard before retrying)';
  run('pebble',['publish','--non-interactive','--is-published','--pbw',pbw,
    '--api-base','https://appstore-api.repebble.com','--version',version,
    '--release-notes',read(notes).trim()],{stdio:'inherit'});
  console.log('Published',tag,head);
}
release().catch(error=>{
  // Wrangler errors can include private endpoints and account identifiers.
  console.error('Release stopped while '+step+'.',error.cmd || error.cause ? '' : error.message);
  process.exitCode=1;
});
