import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { oldestMonth, retained, retentionMinimum } from '../src/counters.js';
import { metricNames, validReport } from '../src/validation.js';
import { paired, validCell } from '../src/batch.js';
import { minimum, visible } from './privacy.js';
import { generate } from './demo.js';

async function readLocal() {
  const token = process.env.STATS_TOKEN;
  if (!token || token.length < 32) throw Error('Set STATS_TOKEN for the local Worker.');
  const data = {};
  for (const metric of metricNames) {
    const res = await fetch('http://127.0.0.1:8787/v1/stats?metric=' + metric, {
      headers: {Authorization: 'Bearer ' + token}, redirect: 'error'
    });
    if (!res.ok) throw Error('Worker returned ' + res.status);
    const body = await res.json();
    if (body.schema !== 2 || metric !== body.metric) throw Error('Unexpected schema');
    for (const row of body.rows) addRow(data, metric, row);
  }
  return data;
}

function addRow(data, metric, {period, activity, bin, count}) {
  const sample = {schema: 2, metric, bins: {[bin]:1}};
  if (activity) sample.activity = activity;
  if (!(validReport(sample) || validCell(metric,activity,bin)) || !/^\d{4}-(0[1-9]|1[0-2])(-\d\d)?$/.test(period) ||
      !Number.isSafeInteger(count) || count < 1 || typeof activity !== 'string') {
    throw Error('Unexpected aggregate');
  }
  const table = data[metric] ??= {};
  ((table[period] ??= {})[activity] ??= {})[bin] = count;
}

// Use the signed-in CLI. Only validated counter values go into the HTML.
function queryRemote(sql) {
  const result = execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB',
    '--config', 'wrangler.production.jsonc', '--remote', '--json', '--command', sql
  ], {encoding:'utf8', maxBuffer:16*1024*1024});
  const [query] = JSON.parse(result);
  if (!query.success) throw Error('D1 snapshot failed');
  return query.results;
}

function readRemote() {
  const now = Date.now();
  // Older deployments have no approvals. Keep their original cutoff until migration 0004.
  const hasRetention=queryRemote("SELECT name FROM sqlite_schema WHERE type='table' AND name='retained_periods'").length===1;
  // One statement keeps the warning and the chart totals consistent during review.
  const sql = `SELECT period, metric, activity, bin, count FROM accepted_counters
    WHERE (count >= ${minimum} OR metric NOT IN (${[...paired].map(name=>"'"+name+"'").join(',')}))
      AND (period >= '${oldestMonth(now)}' OR ${hasRetention?retained:'0'})
    UNION ALL SELECT NULL, NULL, NULL, kind, COUNT(*) FROM review_summary GROUP BY kind
    ORDER BY period, metric, activity, bin`;
  const rows = queryRemote(sql);
  const data = {};
  for (const row of rows) {
    if (row.metric === null) review.push({kind:row.bin, n:row.count});
    else if (visible(row,now)) addRow(data, row.metric, row);
  }
  console.log('Built accepted snapshot with sparse cross-tabulations withheld');
  return data;
}
const local = process.argv.includes('--local');
const remote = process.argv.includes('--remote');
if (local && remote) throw Error('Choose one snapshot source');
const review = [];
const data = remote ? readRemote() : local ? await readLocal() : generate();
// Apply the same sparse-cell rule to the synthetic preview before embedding it.
if (!remote && !local) {
  for (const metric of paired) for (const groups of Object.values(data[metric]||{})) {
    for (const bins of Object.values(groups)) {
      for (const [key,n] of Object.entries(bins)) if (n<minimum) delete bins[key];
    }
  }
}
const read = path => readFileSync(path, 'utf8');
const icons = Object.fromEntries(['walk','run','bike'].map((name,i) => [
  ['walking','running','cycling'][i],
  read('../resources/icon-sources/material-symbols-rounded/directions_'+name+'_fill1_40px.svg')
]));
const output = remote ? 'pacelet-dashboard-remote.html' : local ? 'pacelet-dashboard-local.html' : 'pacelet-dashboard.html';
const page = read('dashboard/index.html')
  .replace('<!--review-->', () => (remote ? '<aside class="review">Private snapshot · Cross-tabulations omit monthly cells below '+minimum+' observations. Only reviewed periods can extend beyond 24 months. Older counts below '+retentionMinimum+' are omitted. Missing figures can lower totals.</aside>' : '') + (review.length ? '<aside class="review">Snapshot exclusions across all dates · ' +
    review.map(({kind,n}) => {
      if (!['pending','quarantined','excluded','omitted'].includes(kind) || !Number.isSafeInteger(n)) {
        throw Error('Invalid review summary');
      }
      return n+' '+kind+(kind==='excluded'?' period':' day')+(n===1?'':'s');
    }).join(' · ') + '. Charts and exports include accepted counts only.</aside>' : ''))
  .replace('/*style*/', () => read('dashboard/style.css'))
  .replace('/*data*/', () => 'const remote = '+remote+', demo = '+ !(local || remote) +', icons = '+JSON.stringify(icons)+
    ', data = '+ JSON.stringify(data).replaceAll('<','\\u003c')+';')
  .replace('/*app*/', () => read('dashboard/app.js'))
  .replace('<!--icon-->', () => read('../store-assets/pacelet-app-icon.svg'));
writeFileSync(output, page, {mode:0o600});
console.log('Built '+output);
