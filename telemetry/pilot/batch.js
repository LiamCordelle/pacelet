// Explicitly separate the batch protocol and release scope from both v2 pilots.
import {directFetch} from './direct.js';
import {reply} from './protocol.js';
import {parseReport} from '../src/worker.js';
import {prune} from '../src/counters.js';
import {validBatch,batchStatements,batchLimits} from '../src/batch.js';

const protocol={
  domain:'pacelet-v3',challenge:'/v3/challenge',report:'/v3/report',
  statements:batchStatements,
  async receipt(db,report,now) {
    if (report.schema!==4) return null;
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(report.submission));
    const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    return db.prepare('INSERT INTO batch_receipts VALUES (?,?)')
      .bind(digest,Math.ceil(now/3600000)+7*24);
  },
  async parse(request) {
    if (Number(request.headers.get('content-length'))>8192) return reply(413);
    const parsed=await parseReport(request,validBatch,8192);
    if (parsed instanceof Response) return parsed;
    // Require the phone's compact JSON. Reject duplicate fields and alternate
    // encodings that could carry data outside the counter vocabulary.
    const canonical=new TextEncoder().encode(JSON.stringify(parsed.report));
    if (canonical.length!==parsed.raw.length || !canonical.every((byte,i)=>byte===parsed.raw[i])) return reply(400);
    return parsed;
  }
};

export function batchHandler(host,challenge,report,{production=false}={}) {
  const routes={...protocol,challenge,report};
  if (production) {
    routes.parse = async request => {
      const parsed = await protocol.parse(request);
      if (parsed instanceof Response) return parsed;
      return parsed.report.schema === 4 ? parsed : reply(400);
    };
  }
  return async function fetch(request,env) {
    const response=await directFetch(request,env,routes,host);
    if (production) response.headers.delete('X-Pacelet-Pilot');
    else response.headers.set('X-Pacelet-Pilot','v3');
    return response;
  };
}

export default {
  fetch:batchHandler('pacelet-pilot.invalid',protocol.challenge,protocol.report),
  async scheduled(event,env) {
    const time=event.scheduledTime;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM batch_receipts WHERE expiry_hour<=?').bind(Math.floor(time/3600000)),
      env.DB.prepare('DELETE FROM pilot_spent WHERE expiry_minute<=?').bind(Math.floor(time/60000)),
      env.DB.prepare('DELETE FROM batch_budget WHERE day<?').bind(new Date(time).toISOString().slice(0,10))
    ]);
    if (event.cron==='15 3 * * *') await prune(env.DB,time,batchLimits);
  }
};
