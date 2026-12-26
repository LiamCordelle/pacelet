// Private operator commands only. No review operations are exposed over HTTP.
import {retentionMinimum} from './src/counters.js';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export function reviewQuery(action, label) {
  if (action === 'list' && !label) return `
    SELECT day AS period,status,reports,units,
      (SELECT MAX(count) FROM daily_bins b WHERE b.day=r.day) AS peak
    FROM review_days r
    UNION ALL SELECT label,kind,NULL,NULL,NULL FROM review_summary
      WHERE kind IN ('excluded','omitted') ORDER BY period DESC`;
  if (action === 'retention' && !label) return `
    SELECT period, COUNT(*) AS cells, SUM(count>=${retentionMinimum}) AS eligible,
      period IN (SELECT period FROM retained_periods) AS approved
    FROM counters WHERE period NOT IN (SELECT period FROM excluded_periods)
    GROUP BY period ORDER BY period`;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(label);
  const month = /^\d{4}-\d{2}$/.test(label);
  if (day || month) {
    const date = new Date(label);
    if (!isNaN(date) && date.toISOString().slice(0,label.length) === label) {
      if (day && (action === 'accept' || action === 'quarantine')) {
        const status = action === 'accept' ? 'accepted' : 'quarantined';
        const closed = action === 'accept' ? " AND day<date('now','-1 day')" : '';
        return `UPDATE review_days SET status='${status}' WHERE day='${label}'${closed} RETURNING day,status`;
      }
      if (month || date.getUTCDay() === 1) {
        if (action === 'forget') return `DELETE FROM retained_periods WHERE period='${label}' RETURNING period`;
        if (action === 'retain') {
          const end = month ? `date('${label}-01','+1 month')` : `date('${label}','+7 days')`;
          return `INSERT OR IGNORE INTO retained_periods
            SELECT '${label}' WHERE ${end}<=date('now','-28 days')
            AND '${label}' >= strftime('%Y-%m','now','start of month','-23 months')
            AND NOT EXISTS (SELECT 1 FROM daily_bins WHERE period='${label}')
            AND NOT EXISTS (SELECT 1 FROM excluded_periods WHERE period='${label}')
            AND EXISTS (SELECT 1 FROM counters WHERE period='${label}' AND count>=${retentionMinimum})
            RETURNING period`;
        }
        if (action === 'exclude') return `INSERT OR IGNORE INTO excluded_periods VALUES ('${label}') RETURNING period`;
        if (action === 'restore') return `DELETE FROM excluded_periods WHERE period='${label}' RETURNING period`;
      }
    }
  }
  throw Error('Use list, retention, accept/quarantine YYYY-MM-DD or retain/forget/exclude/restore YYYY-MM or UTC Monday YYYY-MM-DD');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, action='list', label, ...rest] = process.argv.slice(2);
  if (!['--local','--remote'].includes(target) || rest.length) {
    throw Error('Specify --local or --remote followed by a review command');
  }
  const config = target === '--remote' ? 'wrangler.production.jsonc' : 'wrangler.jsonc';
  const result = execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js',
    'd1','execute','DB',target,'-c',config,'--json','--command',reviewQuery(action,label)],
    {encoding:'utf8'});
  const [query] = JSON.parse(result);
  if (!query.success) throw Error('Review operation failed');
  if (query.results.length) console.table(query.results);
  else console.log(action === 'list' ? 'No review records.' : 'No matching change.');
}
