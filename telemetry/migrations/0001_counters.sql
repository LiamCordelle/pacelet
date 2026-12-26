CREATE TABLE counters (
  period TEXT NOT NULL CHECK (length(period) IN (7, 10)),
  metric TEXT NOT NULL,
  activity TEXT NOT NULL CHECK (activity IN ('', 'walking', 'running', 'cycling')),
  bin TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (typeof(count) = 'integer' AND count > 0),
  PRIMARY KEY (period, metric, activity, bin)
) WITHOUT ROWID;
