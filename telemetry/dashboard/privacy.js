import {paired} from '../src/batch.js';
import {periodFor} from '../src/counters.js';

// Filter before serialisation. This applies to individual UTC months even
// when the dashboard later sums them across a longer range.
export const minimum = 5;
export function visible({metric,period,count},now) {
  return period <= periodFor(metric,now) && (!paired.has(metric) || count >= minimum);
}
