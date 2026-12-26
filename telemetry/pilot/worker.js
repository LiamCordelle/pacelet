// Access is mandatory here. The standalone local experiment has a separate entry point.
import {handle, reply, scheduled} from './protocol.js';

const localHost = 'pacelet-pilot.invalid';
const edgeHost = 'pacelet-auth-pilot.invalid';

export default {
  fetch(request, env, ctx) {
    if (!env.ACCESS_AUD || ctx?.access?.aud !== env.ACCESS_AUD) return reply(403);
    const host = env.PILOT_HOST ?? localHost;
    if (host !== localHost && host !== edgeHost) return reply(503);
    return handle(request, env, host);
  },
  scheduled
};
