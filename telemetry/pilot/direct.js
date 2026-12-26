// Local synthetic pilot only. No live destination or Access fallback.
import {handle, reply, scheduled, secret, validEndpoint} from './protocol.js';

const encoder = new TextEncoder();
const localHost = 'pacelet-pilot.invalid';

export function directFetch(request, env, protocol, host=localHost) {
  if (env.PILOT_ENABLED !== 'true' || !secret(env.ISSUER_KEY) ||
      !Number.isSafeInteger(Number(env.EXPIRES_AT_MS)) ||
      Number(env.EXPIRES_AT_MS) <= Date.now()) return reply(503);
  if (request.method !== 'POST') return reply(405);
  if (!validEndpoint(request,host,protocol)) return reply(404);

  // A cohort identifies a release, never an installation. Check on both calls
  // so withdrawing a release also invalidates its outstanding challenges.
  const cohort = request.headers.get('X-Pacelet-Release');
  const auth = request.headers.get('Authorization');
  if (!cohort || !/^[a-z0-9-]{1,32}$/.test(cohort) ||
      !auth || !/^Bearer [0-9a-f]{64}$/.test(auth)) return reply(401);
  try {
    const releases = JSON.parse(env.RELEASES);
    if (!Object.hasOwn(releases,cohort)) return reply(401);
    const release = releases[cohort];
    if (release.enabled !== true || !Number.isSafeInteger(release.expiresAt) ||
        release.expiresAt <= Date.now()) return reply(401);
    if (protocol ? release.scope !== 'batch' : !['usage','exercise'].includes(release.scope)) return reply(503);
    if (!secret(release.credential) || !secret(release.reportKey) ||
        release.credential === release.reportKey || release.credential === env.ISSUER_KEY ||
        release.reportKey === env.ISSUER_KEY) return reply(503);
    if (!crypto.subtle.timingSafeEqual(encoder.encode(auth.slice(7)),
        encoder.encode(release.credential))) return reply(401);
    return handle(request, {
      PILOT_ENABLED:env.PILOT_ENABLED, ISSUER_KEY:env.ISSUER_KEY, COHORT:cohort,
      SCOPE:release.scope, REPORT_KEY:release.reportKey,
      EXPIRES_AT_MS:Math.min(release.expiresAt,Number(env.EXPIRES_AT_MS)),
      REPORT_LIMIT:env.REPORT_LIMIT, DB:env.DB
    },host,protocol);
  } catch { return reply(503); }
}

export default {
  fetch(request,env) { return directFetch(request,env); },
  scheduled
};
