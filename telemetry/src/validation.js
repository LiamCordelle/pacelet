// Exact schema-2 vocabulary. Arbitrary client labels must never become D1 keys.
const sports = ['walking', 'running', 'cycling'];
const yesNo = ['yes', 'no'];
const frequencies = ['none', 'one', 'multiple'];
const viewTimes = ['under_5s', '5_15s', '15s_plus'];

function range(start, end, step = 1, suffix = '') {
  const bins = [];
  for (let i = start; i <= end; i += step) bins.push(String(i) + suffix);
  return bins;
}

function capped(first, limit, step = 1) {
  return [...range(first, limit - 1, step), limit + '_plus'];
}

function paceBins(low, high) {
  const time = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  const bins = ['under_' + time(low) + '/km', time(high) + '/km_plus'];
  for (let s = low; s < high; s += 10) bins.push(time(s) + '-' + time(s + 9) + '/km');
  return bins;
}

const general = {
  activity: sports, first_sport: sports, primary_sport: [...sports, 'tie'],
  monthly_sports: [...sports, 'walking_running', 'walking_cycling',
    'running_cycling', 'walking_running_cycling'],
  weekday: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  return_days: [...range(0, 14), '15_30', '31_plus'],
  weekly_active: ['active'], monthly_active: ['active'],
  activities_per_day: capped(1, 4), weekly_activities: capped(1, 15),
  monthly_activities: capped(1, 31), weekly_days: range(1, 7), monthly_days: range(1, 31),
  weekly_minutes: capped(0, 1200, 30), consecutive_weeks: capped(1, 52),
  consecutive_months: capped(1, 24), months_since_first: capped(0, 24),
  lifetime_milestone: ['1', '2', '5', '10', '25', '50', '100'],
  monthly_milestone: ['5', '10', '20'],
  feature: ['history', 'history_detail', 'button_guide', 'laps', 'route'],
  laps_view: viewTimes, route_view: viewTimes, connection: ['reconnected'],
  app_version: ['0.9.1', '0.10.0', '0.11.0', '0.12.0', '0.13.0', '0.13.1', '0.14.0'], platform: ['ios', 'android'], motion: ['full', 'key_moments', 'off'],
  strava_enabled: yesNo, strava_configured: yesNo, strava_auto: yesNo,
  gps: ['locked', 'failed', 'cancelled'],
  gps_lock: ['under_5s', '5_15s', '15_30s', '30_60s', '60s_plus'],
  gps_gaps: frequencies, gps_recoveries: frequencies,
  save: ['saved', 'failed'], recovery: ['offered', 'resumed', 'saved', 'discarded'],
  tcx: ['prepared', 'failed'], strava: ['uploading', 'uploaded', 'failed', 'unconfirmed', 'retry']
};
const duration = [...range(0, 9, 1, 'min'), ...range(10, 115, 5, 'min'),
  ...range(120, 225, 15, 'min'), ...range(240, 480, 30, 'min'), '480min_plus'];
const bySport = {
  distance: [...range(0, 0.75, 0.25, 'km'), ...range(1, 19, 1, 'km'),
    ...range(20, 48, 2, 'km'), ...range(50, 95, 5, 'km'),
    ...range(100, 200, 10, 'km'), '200km_plus'],
  moving_duration: duration, elapsed_duration: duration,
  paused_percent: range(0, 100, 5), pauses: [...range(0, 5), '6_10', '11_plus'],
  weekly_km: capped(0, 300, 5)
};

const vocabulary = new Map();
function register(metric, activity, bins) {
  if (!vocabulary.has(metric)) vocabulary.set(metric, new Map());
  vocabulary.get(metric).set(activity, new Set(bins));
}
for (const [metric, bins] of Object.entries(general)) register(metric, '', bins);
for (const [metric, bins] of Object.entries(bySport)) {
  for (const sport of sports) register(metric, sport, bins);
}
register('pace', 'running', paceBins(180, 900));
register('pace', 'walking', paceBins(360, 1800));
register('speed', 'cycling', ['under_5kmh', ...range(5, 50, 1, 'kmh'), '50kmh_plus']);

// Historical observations have separate receipt-month distributions.
for (const name of ['activity','distance','moving_duration','pace','speed']) {
  vocabulary.set('history_'+name,vocabulary.get(name));
}

export const knownMetric = name => vocabulary.has(name);

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validReport(value) {
  if (!object(value) || value.schema !== 2 || !object(value.bins)) return false;
  const scoped = Object.hasOwn(value, 'activity');
  if (Object.keys(value).length !== (scoped ? 4 : 3) || (scoped && !value.activity)) return false;
  const allowed = vocabulary.get(value.metric)?.get(scoped ? value.activity : '');
  if (!allowed) return false;
  const entries = Object.entries(value.bins);
  if (!entries.length || entries.length > 16) return false;
  let total = 0;
  for (const [bin, count] of entries) {
    if (!allowed.has(bin) || !Number.isSafeInteger(count) || count <= 0) return false;
    total += count;
  }
  return total <= 64;
}

export const metricNames = [...vocabulary.keys()];

// Build-time only. The phone validates individual increments before queueing.
export function phoneBins() {
  const bins = {};
  for (const [metric, groups] of vocabulary) {
    for (const [sport, allowed] of groups) {
      bins[metric + '/' + sport] = [...allowed];
    }
  }
  return bins;
}
