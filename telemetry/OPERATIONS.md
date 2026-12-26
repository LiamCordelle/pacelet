# Pacelet telemetry operations

Liam Cordelle owns the launch decision and incident response. Run these commands
from `telemetry/` with Node 24, the locked dependencies and a signed-in Wrangler.
If Wrangler lists several accounts, set `CLOUDFLARE_ACCOUNT_ID` explicitly.
Keep credentials, output and dashboard snapshots private. The monitor runs on
demand. It sends no alerts and does not open routes, store logs or alter data.

## Store release 0.10.0

The 0.11.0 update shares the original store credential and deadline. Build
a package during a live window with `node packaging/stage.mjs build-update`.
This only reads the live state. Do not rerun the launch script for an update.
The `history_activity` metric counts imported workouts by sport and receipt
month. The other `history_` distributions describe those workouts separately.

The 14-day window opened on 24 December 2026. The store credential expires
at **07:07:13 UTC on 7 January 2027**. Expiry blocks submissions but leaves
the public route reachable and requests can still consume quota. Check
`npm run ops:status -- --expect-live` during the window and review the
results before expiry. Close the route using the shutdown procedure if
ending the pilot. Obtain approval before extending collection. A deployment
using the closed defaults interrupts live collection.

## Scheduled cleanup

Production removes expired challenge hashes, submission receipts and old
budgets on the hour. Authentication checks expiry on every request. At
03:15 UTC the daily job also handles retention. Expect 25 scheduled runs
per full UTC day. The monitor flags challenge hashes more than 75 minutes
past expiry, allowing an hour between runs plus 15 minutes of delay.

## Before launch and during the first fortnight

```sh
npm run ops:status
npm run ops:stop
```

The first command expects collection to be closed. The second prints a dry run.
Check the account, EU binding, both schedules, route state and logging before
launch. In the Cloudflare dashboard, check the Worker’s settings for Logs,
Traces, Logpush, tail consumers, routes and domains. Do this even when the API
omits a field. Keep previews off and do not add custom domains or zone routes.
The stop command controls the workers.dev route and preview URLs only.

After a separately approved launch, run these checks at launch, again about an
hour later, then daily during observation and after any incident.

```sh
npm run ops:status -- --expect-live
node review.js --remote list
```

The flag only changes the expected state. Live means the route, switch and
required binding names are present. Check expiry and the actual signed delivery
separately. A binding name cannot establish that a release is valid.
Exit 0 means no warnings, 1 means review the warnings and 2 means the check
failed. Missing information must be verified independently.

- `requests`, `errors`, `rowsRead` and `rowsWritten` are UTC-day account
  analytics. `workerRequests` is the Pacelet subset, including maintenance
  invocations. These are estimates and can lag. Rejected requests can still
  consume quota. Errors here do not count all HTTP rejections.
- `reports` and `writes` come from today's transactional submission budget.
  They count unique committed saves and estimated logical writes. The account
  also pays for indexes, maintenance, operator queries and other workloads.
- At 80% of the [Workers Free request allowance](https://developers.cloudflare.com/workers/platform/limits/)
  or [D1 daily read or write allowances](https://developers.cloudflare.com/d1/platform/pricing/),
  check the account dashboard immediately. The configured daily baselines are
  100,000 requests, 5 million reads and 100,000 writes. Also review at 800
  reports or 32,000 logical writes. These warnings do not enforce provider caps.
- Investigate errors, quarantined or overdue days, stale receipts or challenges,
  and Worker traffic above 500 plus five calls per report. This initial heuristic
  allows for schedules and retries. A quiet app or small totals cannot rule out
  manipulation. Review these thresholds after the first fortnight.

## Long-term aggregates

After migration 0004 the default remains automatic expiry after the current
month and 23 preceding months. No action is needed unless you want to keep
a reviewed month or week for longer. Before the oldest month rolls off, use
`node review.js --remote retention` to list periods, numbers of cells,
numbers meeting the five-observation floor and previous approvals. The list
does not grant approval or establish anonymity.

Use a private dashboard filtered to the period to assess small populations,
unusual combinations, comparisons with other snapshots, other available
information and whether totals could reveal suppressed cells. Five observations
can all come from one person. If identification is reasonably possible or
uncertain, leave the period unapproved. Record the decision and reason
without personal details. Revisit earlier approvals as circumstances change.

- `node review.js --remote retain YYYY-MM` approves a month. Use a Monday in
  YYYY-MM-DD format for a week. Weeks and months are independent. The command
  requires a complete period past daily staging, with no outstanding daily
  rows, at least one eligible count and no exclusion. It cannot rescue an
  expired period. Check the returned period before relying on it.
- `node review.js --remote forget YYYY-MM` revokes approval. This also accepts
  a Monday. The ordinary cutoff then applies. Older counts disappear from
  new reads and are removed by the next daily sweep. An exclusion still in
  effect at the daily sweep also cancels approval.
- After the cutoff every cell below five expires, even in approved periods.
  Missing cells can make older totals incomplete. No security record, daily
  bin or individual submission is preserved by this process.

Keep private dashboard HTML and CSVs outside sync or backup folders. Review
them regularly and delete unnecessary copies. Refresh or discard snapshots
before any included counts expire or lose approval. D1 cleanup cannot update
downloads. Do not keep unfiltered database dumps as long-term archives.

## Emergency stop

Stop on unexpected collection, exposure of private data or credentials,
unexplained sustained spikes, failed retention or a credible risk of exhausting
the account. Do not wait for a quota warning if a problem is already clear.

```sh
npm run ops:stop -- --confirm-pacelet
npm run ops:status
```

The confirmed command checks the Worker and database binding, disables the
workers.dev and preview routes and removes the entire RELEASES secret when
present. This revokes all release groups, including outstanding challenges.
It attempts both actions and checks the control plane afterwards. Requests
already processing may finish. Neither the database nor schedules are deleted.
The command has no enable operation. Never run it as a routine check.

1. If either action fails, immediately use the Cloudflare dashboard to disable
   all routes and previews and remove RELEASES. Check custom domains separately.
   Verify from outside Cloudflare that the public address no longer reaches
   the Worker, using a harmless request without credentials or workout data.
   A Worker-generated rejection alone does not prove the route is closed.
2. The emergency command deliberately leaves other settings alone. A partial
   state is expected if COLLECTION_ENABLED is still true. Restore the reviewed
   closed configuration using the deployment instructions in [README](README.md#deployed-service).
   Recheck routes, collection, logging, secrets and both cleanup schedules.
   Do not roll back to a version containing compromised credentials.
3. Inspect `node review.js --remote list`. Follow the [review commands](README.md)
   to quarantine affected UTC days before rollup, or exclude affected periods
   after rollup. Regenerate private dashboards and withdraw affected exports.
   Do not erase evidence or change unrelated days.
4. Record the UTC incident window and actions without request details. Review
   any privacy implications. Require fresh credentials and a new go-live decision
   before reopening. Phones may retry eligible pending saves for seven days.

## Rehearsal

`node --test test/operations.test.js` uses a simulated control plane, the real
Worker handler and in-memory SQLite. It exercises target mismatches, partial
shutdown, outstanding signatures, 1,000 synthetic saves, the hard cap,
quarantine and scheduled expiry with collection disabled. It never writes to
Cloudflare. Repeat the external closure check during a controlled live test.
