// This entry point has no unsigned ingestion or dashboard routes. An explicit
// switch, secret route configuration and a live release are all required.
import closed from './closed.js';
import batch, {batchHandler} from '../pilot/batch.js';

export default {
  async fetch(request,env) {
    if (env.COLLECTION_ENABLED !== 'true' || !env.DELIVERY_ROUTES) {
      return closed.fetch(request);
    }
    try {
      const {host,challenge,report}=JSON.parse(env.DELIVERY_ROUTES);
      const path=value=>typeof value==='string' && /^\/[0-9a-f]{24}$/.test(value);
      if (typeof host!=='string' || !/^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(host) ||
          !path(challenge) || !path(report) || challenge===report) return closed.fetch(request);
      const cohort=request.headers.get('X-Pacelet-Release') || '';
      if (!/^rel-[0-9a-f]{24}$/.test(cohort)) return new Response(null,{status:401});
      const handle=batchHandler(host,challenge,report,{production:true});
      return await handle(request,{
        PILOT_ENABLED:'true',EXPIRES_AT_MS:env.EXPIRES_AT_MS,
        ISSUER_KEY:env.ISSUER_KEY,RELEASES:env.RELEASES,
        DB:env.DB,REPORT_LIMIT:env.REPORT_LIMIT
      });
    } catch {
      return new Response(null,{status:503});
    }
  },
  scheduled:batch.scheduled
};
