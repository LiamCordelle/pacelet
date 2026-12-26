// Isolated pilot. No fallback to the original unsigned routes.
import {parseReport} from '../src/worker.js';
import {counterStatements, prune} from '../src/counters.js';

const utf8 = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g), b => parseInt(b,16));
export const secret = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const reply = (status, body = null) => new Response(body, {
  status, headers:{'Cache-Control':'no-store', 'Content-Type':'text/plain', 'X-Pacelet-Pilot':'v2'}
});
const key = (value, use) => crypto.subtle.importKey('raw', unhex(value),
  {name:'HMAC', hash:'SHA-256'}, false, [use]);

async function issue(env, minute) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = [env.COHORT,minute,nonce].join('.');
  const tag = await crypto.subtle.sign('HMAC',await key(env.ISSUER_KEY,'sign'),utf8.encode(challenge));
  return reply(200,challenge+'.'+hex(tag));
}

async function submit(request, env, now, minute, host, protocol) {
  const challenge = request.headers.get('X-Pacelet-Challenge') || '';
  const mac = request.headers.get('X-Pacelet-MAC');
  if (!secret(mac) || !/^[a-z0-9-]{1,32}\.\d{8}\.[0-9a-f]{32}\.[0-9a-f]{64}$/.test(challenge)) return reply(401);
  const [cohort,issued,nonce,tag] = challenge.split('.');
  const age = minute - Number(issued);
  if (cohort !== env.COHORT || age < 0 || age > 2) return reply(401);
  if (!await crypto.subtle.verify('HMAC',await key(env.ISSUER_KEY,'verify'),
      unhex(tag),utf8.encode([cohort,issued,nonce].join('.')))) return reply(401);
  if (request.headers.get('Content-Type') !== 'application/json' ||
      request.headers.has('Content-Encoding')) return reply(415);
  const parsed = protocol.parse ? await protocol.parse(request) : await parseReport(request);
  if (parsed instanceof Response) return parsed;
  const prefix = utf8.encode([protocol.domain,host,'POST',protocol.report,challenge,''].join('\n'));
  const message = new Uint8Array(prefix.length + parsed.raw.length);
  message.set(prefix);
  message.set(parsed.raw, prefix.length);
  if (!await crypto.subtle.verify('HMAC',await key(env.REPORT_KEY,'verify'),
      unhex(mac),message)) return reply(401);

  // The Access reference pilot uses the original schema. Direct releases must
  // select one audience of metrics, checked after signature and before D1.
  if (!protocol.statements && env.SCOPE !== undefined) {
    const {metric,bins} = parsed.report;
    const total = Object.values(bins).reduce((sum,n)=>sum+n,0);
    if (env.SCOPE === 'usage') {
      if (metric !== 'weekly_active' || total !== 1) return reply(403);
    } else if (env.SCOPE !== 'exercise' || !['distance','pace','speed'].includes(metric) ||
        total > 4) return reply(403);
  }

  const db = env.DB;
  const digest = hex(await crypto.subtle.digest('SHA-256',unhex(nonce)));
  const day = new Date(now).toISOString().slice(0,10);
  const receipt = protocol.receipt ? await protocol.receipt(db,parsed.report,now) : null;
  // A uniqueness or budget failure rolls back all counters and the reservation.
  try {
    await db.batch([
      db.prepare('INSERT INTO pilot_spent VALUES (?,?)').bind(digest,Number(issued)+3),
      ...(receipt ? [receipt] : []),
      ...(protocol.statements ? protocol.statements(db,parsed.report,now) : [
        db.prepare('INSERT INTO pilot_budget VALUES (?,1) ON CONFLICT(day) DO UPDATE SET reports=reports+1').bind(day),
        ...counterStatements(db,parsed.report,now)
      ])
    ]);
  } catch (error) {
    if (error.message.includes('CHECK constraint failed') && protocol.statements) return reply(429);
    if (error.message.includes('UNIQUE constraint failed: pilot_spent.digest')) return reply(409);
    // A new authenticated challenge for an already committed submission
    // succeeded logically. The failed transaction did not change any counts.
    if (receipt && error.message.includes('UNIQUE constraint failed: batch_receipts.digest')) return reply(204);
    return reply(503);
  }
  return reply(204);
}

const reference={domain:'pacelet-v2',challenge:'/v2/challenge',report:'/v2/report'};

export function validEndpoint(request, host, protocol=reference) {
  return request.url === 'https://'+host+protocol.challenge ||
    request.url === 'https://'+host+protocol.report;
}

export async function handle(request, env, host, protocol=reference) {
  try {
    if (env.PILOT_ENABLED !== 'true' || !secret(env.REPORT_KEY) || !secret(env.ISSUER_KEY) ||
        env.REPORT_KEY === env.ISSUER_KEY || !env.COHORT || !/^[a-z0-9-]{1,32}$/.test(env.COHORT) ||
        !Number.isSafeInteger(Number(env.EXPIRES_AT_MS)) || Number(env.EXPIRES_AT_MS) <= Date.now()) return reply(503);
    if (request.method !== 'POST') return reply(405);
    if (!validEndpoint(request,host,protocol)) return reply(404);
    if (!(await env.REPORT_LIMIT.limit({key:'pilot'})).success) return reply(429);
    const now = Date.now(), minute = Math.floor(now/60000);
    if (request.url.endsWith(protocol.challenge)) {
      if (request.body && request.headers.get('content-length') !== '0') return reply(400);
      return await issue(env,minute);
    }
    return await submit(request,env,now,minute,host,protocol);
  } catch { return reply(503); }
}

export async function scheduled(event,env) {
  const time = event.scheduledTime;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pilot_spent WHERE expiry_minute<=?').bind(Math.floor(time/60000)),
    env.DB.prepare('DELETE FROM pilot_budget WHERE day<?').bind(new Date(time).toISOString().slice(0,10))
  ]);
  if (event.cron === '15 3 * * *') await prune(env.DB,time);
}
