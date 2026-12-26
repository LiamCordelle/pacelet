-- Pilot database only. No report ID, cohort, timestamp or body on these rows.
CREATE TABLE IF NOT EXISTS pilot_spent (
  digest TEXT PRIMARY KEY,
  expiry_minute INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE pilot_budget (
  day TEXT PRIMARY KEY,
  reports INTEGER NOT NULL CHECK(reports BETWEEN 1 AND 1000)
) WITHOUT ROWID;
