-- Only UTC receipt days, never a request time or a contributor key.
CREATE TABLE review_days (
  day TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','quarantined')),
  reports INTEGER NOT NULL,
  units INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE daily_bins (
  day TEXT NOT NULL REFERENCES review_days(day) ON DELETE CASCADE,
  period TEXT NOT NULL,
  metric TEXT NOT NULL,
  activity TEXT NOT NULL CHECK(activity IN ('','walking','running','cycling')),
  bin TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(typeof(count) = 'integer' AND count > 0),
  PRIMARY KEY(day,metric,activity,bin)
) WITHOUT ROWID;
CREATE TABLE excluded_periods (period TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE VIEW accepted_counters AS
  SELECT period,metric,activity,bin,SUM(count) AS count FROM (
    SELECT period,metric,activity,bin,count FROM counters
    UNION ALL
    SELECT period,metric,activity,bin,count FROM daily_bins
    JOIN review_days USING(day) WHERE status='accepted'
  ) WHERE period NOT IN (SELECT period FROM excluded_periods)
  GROUP BY period,metric,activity,bin;
-- Preserve a gap warning when quarantined bins age out, without their values.
CREATE TABLE omitted_days (day TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE VIEW review_summary AS
  SELECT status AS kind,day AS label FROM review_days WHERE status!='accepted'
  UNION ALL SELECT 'excluded',period FROM excluded_periods
  UNION ALL SELECT 'omitted',day FROM omitted_days;
