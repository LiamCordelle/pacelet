import {knownMetric, validReport} from './validation.js';
import {increment, stats, prune} from './counters.js';

const limit = 4096;
function reply(status, body, extra = {}) {
  const headers = {'Cache-Control': 'no-store', ...extra};
  return body ? Response.json(body, {status, headers}) : new Response(null, {status, headers});
}

async function ingest(request, env) {
  if (env.COLLECTION_ENABLED !== 'true') return reply(503);
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' || request.headers.has('content-encoding')) return reply(415);
  if (Number(request.headers.get('content-length')) > limit) return reply(413);
  // One shared budget, no customer IP address or device key.
  if (!(await env.REPORT_LIMIT.limit({key: 'reports'})).success) return reply(429);
  const parsed = await parseReport(request);
  if (parsed instanceof Response) return parsed;
  const {report} = parsed;
  await increment(env.DB, report, Date.now());
  return reply(204);
}

export async function parseReport(request, validate=validReport, maxBytes=limit) {
  if (!request.body) return reply(400);
  let report, raw;
  try {
    const bytes = new Uint8Array(maxBytes);
    let offset = 0;
    const reader = request.body.getReader();
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.length > maxBytes) {
        await reader.cancel();
        return reply(413);
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    raw = bytes.subarray(0, offset);
    report = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw));
  } catch {
    return reply(400);
  }
  if (!validate(report)) return reply(400);
  return {report, raw};
}

function authorised(request, token) {
  if (typeof token !== 'string' || token.length < 32) return false;
  const encoder = new TextEncoder();
  const actual = encoder.encode(request.headers.get('authorization') ?? '');
  const expected = encoder.encode('Bearer ' + token);
  return actual.length === expected.length && crypto.subtle.timingSafeEqual(actual, expected);
}

export default {
  async fetch(request, env) {
    const {pathname, search, searchParams} = new URL(request.url);
    try {
      if (pathname === '/health') {
        if (request.method !== 'GET') return reply(405, null, {Allow: 'GET'});
        return reply(200, {ok: true});
      }
      if (pathname === '/v1/report') {
        if (request.method !== 'POST') return reply(405, null, {Allow: 'POST'});
        if (search) return reply(400);
        return await ingest(request, env);
      }
      if (pathname === '/v1/stats' && env.LOCAL_STATS_ENABLED === 'true') {
        if (!authorised(request, env.STATS_TOKEN)) return reply(401);
        if (request.method !== 'GET') return reply(405, null, {Allow: 'GET'});
        const metric = searchParams.get('metric');
        if (!knownMetric(metric) || [...searchParams].length !== 1) return reply(400);
        return reply(200, await stats(env.DB, metric, Date.now()));
      }
      return reply(404);
    } catch {
      // Never log or echo request contents, headers, or database errors.
      return reply(503);
    }
  },
  async scheduled(event, env) {
    await prune(env.DB, event.scheduledTime);
  }
};
