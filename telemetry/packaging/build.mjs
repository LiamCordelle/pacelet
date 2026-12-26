import {randomBytes,randomInt} from 'node:crypto';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import nacl from 'tweetnacl';
import runtime from './sealed.cjs';

const wire=['X-Pacelet-Release','pacelet-v3','X-Pacelet-Challenge','X-Pacelet-MAC'];
const hex = n => randomBytes(n).toString('hex');
const encode = bytes => Buffer.from(bytes).toString('base64');

export function synthetic() {
  return {host:'p-'+hex(12)+'.invalid',challenge:'/'+hex(12),report:'/'+hex(12),
    cohort:'dev-'+hex(12),credential:hex(32),reportKey:hex(32)};
}

export function seal(config,device=false) {
  if (!runtime.valid(config,device)) throw Error('Invalid synthetic release configuration');
  const key = randomBytes(nacl.secretbox.keyLength);
  const nonce = randomBytes(nacl.secretbox.nonceLength);
  // A positional payload keeps private property names independent of minification.
  const payload=[config.host,config.challenge,config.report,config.cohort,
    config.credential,config.reportKey,wire];
  const data = nacl.secretbox(Buffer.from(JSON.stringify(payload)),nonce,key);
  // The wrapping key is recoverable by design. Never include a server secret.
  return {key:encode(key),nonce:encode(nonce),data:encode(data)};
}

function shuffle(items) {
  for(let i=items.length-1;i>0;i--){
    const j=randomInt(i+1);
    [items[i],items[j]]=[items[j],items[i]];
  }
  return items;
}

// Distribute each field across all four generated modules. This is packaging
// only. The complete reconstruction instructions still ship in the PBW.
export function bundle(envelope,device=false) {
  const groups=Array.from({length:4},()=>[]);
  const chunks=[envelope.key.match(/.{11}/g),envelope.nonce.match(/.{8}/g),envelope.data.match(/.{1,12}/g)];
  const slots=shuffle(chunks.flat().map((_,i)=>i));
  const indexes=chunks.map(field=>{
    const order=shuffle(groups.slice());
    return field.map((part,i)=>{
      const slot=slots.pop();
      order[i%groups.length].push({slot,part});
      return slot;
    });
  });
  const files={};
  const loads=groups.map(group=>{
    const name='p'+hex(6);
    files[name]='module.exports=function(a){'+shuffle(group).map(({slot,part})=>
      'a['+slot+']='+JSON.stringify(part)+';').join('')+'};';
    return "require('./"+name+"')(a);";
  });
  const read='function(){var a=[];'+loads.join('')+'return '+JSON.stringify(indexes)+
    '.map(function(row){return row.map(function(i){return a[i];}).join("");});}';
  const source=buildSync({
    stdin:{resolveDir:fileURLToPath(new URL('.',import.meta.url)),
      contents:"module.exports = require('./sealed.cjs').sealed("+read+","+JSON.stringify(device === 'release' ? 'release' : Boolean(device))+");"},
    external:Object.keys(files).map(name=>'./'+name),
    bundle:true,write:false,platform:'browser',format:'cjs',target:'es5',
    mangleProps:/^(host|challenge|report|cohort|credential|reportKey|domain|challengeHeader|macHeader)$/,
    minify:true,sourcemap:false,legalComments:'none',logLevel:'silent'
  }).outputFiles[0].text;
  return {source,files,parts:groups.flat().map(entry=>entry.part)};
}

export function checkLayout(bytes,envelope) {
  const buffer=Buffer.from(bytes);
  for(const value of [...wire,...Object.values(envelope)]){
    if(buffer.includes(value))throw Error('Found an intact packaging field or protocol label');
  }
}

export function scan(bytes,config) {
  const buffer=Buffer.from(bytes);
  for (const value of Object.values(config)) {
    const text=value.replace(/^\//,'');
    if (buffer.includes(text) || buffer.includes(Buffer.from(text).toString('base64')) ||
        (/^[a-f0-9]{64}$/.test(text) && buffer.includes(Buffer.from(text,'hex')))) {
      throw Error('Found a synthetic configuration value in build output');
    }
  }
}
