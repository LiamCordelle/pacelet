-- Additive only. Existing aggregates and review state stay in place.
CREATE TABLE pilot_spent (
  digest TEXT PRIMARY KEY,
  expiry_minute INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE batch_budget (
  day TEXT PRIMARY KEY,
  reports INTEGER NOT NULL CHECK(reports BETWEEN 1 AND 1000),
  writes INTEGER NOT NULL CHECK(writes BETWEEN 1 AND 40000)
) WITHOUT ROWID;

-- No activity, contributor, payload or receipt timestamp. Round retention up
-- to the next UTC hour so even the last permitted retry is covered.
CREATE TABLE batch_receipts (
  digest TEXT PRIMARY KEY,
  expiry_hour INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX batch_receipts_expiry ON batch_receipts(expiry_hour);
