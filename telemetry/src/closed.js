// Production parking configuration. No ingestion, stats or pilot routes are
// imported here. Changing a setting cannot enable the legacy unsigned receiver.
import {prune} from './counters.js';

export default {
  fetch(request) {
    const path = new URL(request.url).pathname;
    const headers = {'Cache-Control': 'no-store'};
    if (path === '/health' && request.method === 'GET') {
      return Response.json({ok:true}, {headers});
    }
    return new Response(null, {status:path === '/v1/report' ? 503 : 404, headers});
  },
  async scheduled(event, env) {
    await prune(env.DB, event.scheduledTime);
  }
};
