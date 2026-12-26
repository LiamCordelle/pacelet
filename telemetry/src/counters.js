const weekly = new Set(['weekly_active', 'weekly_activities', 'weekly_days',
  'weekly_minutes', 'weekly_km', 'consecutive_weeks']);

// Periods describe receipt time. The client cannot choose a date.
export function periodFor(metric, time) {
  const date = new Date(time);
  if (!weekly.has(metric)) return date.toISOString().slice(0, 7);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

// A minimum count is an extra guard, never evidence of distinct contributors.
export const retentionMinimum = 5;
export const retained = `(count >= ${retentionMinimum} AND period IN (SELECT period FROM retained_periods))`;

export function oldestMonth(time) {
  const date = new Date(time);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 23);
  return date.toISOString().slice(0, 7);
}

const dayAt = (time, offset = 0) => new Date(time + offset * 86400000).toISOString().slice(0, 10);

// Starting thresholds for a small pilot, not guarantees of authenticity.
export const limits = {reports: 2500, units: 5000, bin: 250};

export function volumeStatement(db, day, units, thresholds = limits) {
  return db.prepare(`
    INSERT INTO review_days (day,reports,units) VALUES (?,1,?)
    ON CONFLICT(day) DO UPDATE SET reports=reports+1, units=units+excluded.units,
      status=CASE WHEN reports+1 > ? OR units+excluded.units > ? OR status!='pending'
        THEN 'quarantined' ELSE 'pending' END
  `).bind(day, units, thresholds.reports, thresholds.units);
}

export function counterStatements(db, report, time) {
  const day = dayAt(time);
  const period = periodFor(report.metric, time);
  const units = Object.values(report.bins).reduce((a,b) => a+b, 0);
  const volume = volumeStatement(db,day,units);
  const statement = db.prepare(`
    INSERT INTO daily_bins (day,period,metric,activity,bin,count)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(day,metric,activity,bin)
    DO UPDATE SET count=count+excluded.count
  `);
  return [volume, ...Object.entries(report.bins).map(([bin, count]) =>
    statement.bind(day, period, report.metric, report.activity ?? '', bin, count))];
}

export async function increment(db, report, time) {
  await db.batch(counterStatements(db, report, time));
}

export async function stats(db, metric, time) {
  const {results} = await db.prepare(`
    SELECT period,activity,bin,count FROM accepted_counters
    WHERE metric=? AND (period>=? OR ${retained}) AND period<=?
    ORDER BY period,activity,bin
  `).bind(metric, oldestMonth(time), periodFor(metric,time)).all();
  return {schema:2, metric, periods:weekly.has(metric) ? 'utc-week' : 'utc-month', rows:results};
}

// Run after a full quiet day. Manual decisions survive subsequent sweeps.
// Roll up and remove staging in one transaction so retries cannot double count.
export function prune(db, time, thresholds = limits) {
  const cutoff = dayAt(time, -28);
  const oldest = oldestMonth(time);
  return db.batch([
    db.prepare(`UPDATE review_days SET status=CASE
      WHEN EXISTS (SELECT 1 FROM daily_bins WHERE day=review_days.day AND count>?)
      THEN 'quarantined' ELSE 'accepted' END
      WHERE status='pending' AND day<?`).bind(thresholds.bin, dayAt(time,-1)),
    db.prepare(`INSERT INTO counters (period,metric,activity,bin,count)
      SELECT period,metric,activity,bin,SUM(count) FROM daily_bins
      JOIN review_days USING(day) WHERE status='accepted' AND day<?
      GROUP BY period,metric,activity,bin
      ON CONFLICT(period,metric,activity,bin) DO UPDATE SET count=count+excluded.count`).bind(cutoff),
    db.prepare(`INSERT OR IGNORE INTO omitted_days SELECT day FROM review_days
      WHERE day<? AND status='quarantined'`).bind(cutoff),
    db.prepare('DELETE FROM omitted_days WHERE day<?').bind(oldest),
    db.prepare('DELETE FROM review_days WHERE day<?').bind(cutoff),
    // Excluded periods must never reappear when the exclusion marker expires.
    db.prepare('DELETE FROM retained_periods WHERE period IN (SELECT period FROM excluded_periods)'),
    db.prepare(`DELETE FROM counters WHERE period<? AND NOT ${retained}`).bind(oldest),
    db.prepare('DELETE FROM excluded_periods WHERE period<?').bind(oldest)
  ]);
}
