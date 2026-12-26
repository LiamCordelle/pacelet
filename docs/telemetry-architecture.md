# Pacelet exercise statistics · Local preview

Read the [privacy policy](../PRIVACY.md) for the user-facing explanation.
After editing that policy run `node tools/build_privacy.js` to refresh the
offline copy in phone settings. The test suite checks that they match.

Run `npm run telemetry:preview` to regenerate the [synthetic example](telemetry-examples.json)
with the shipping JavaScript and an in-memory store. The array is a review
fixture. The [local Worker and D1 setup](../telemetry/README.md) accepts one
synthetic histogram per request. The ordinary SDK build disables delivery. For the published store build see the
[store notice](telemetry-review/PRIVACY.md) and [live rollout](telemetry-worker-plan.md). The [interim authentication design](telemetry-auth.md)
has an isolated local prototype. Daily staging, quarantine and recovery are described in the
[review guide](../telemetry/README.md#review-and-recovery).
The private dashboard reads counters via authenticated Wrangler. See the
[deployment notes](../telemetry/README.md#deployed-service).

## Consent and privacy

Only a current, explicit opt-in enables counting. Older preview acceptances
require a new decision and refusals stand. Turning Off clears the in-memory
distributions and removes `paceletUsageCounters`. Nothing scans saved history.
Only workouts started and saved under continuous consent in this runtime
contribute exercise measurements. Recovery can count as an action without
reconstructing the original workout. Duplicate FINISH acknowledgements skip
counting. Storage pressure may lose counts but cannot prune recorded workouts.

`index.js` passes numerical summaries and allowlisted categories into
`telemetry.js`. No workout objects, coordinates, routes, GPS accuracy,
altitude, health readings, steps, HR settings, HR screen events, individual
splits, credentials, IDs, platform strings or raw error messages enter the
distributions. The app's own recording, export and Strava flows are unchanged.

## Schema 2

One histogram contains `schema`, `metric`, optional `activity` (walking,
running or cycling), and `bins` mapping categories to counts. A workout
increments separate histograms. There is no shared event key or event order.
Version, preferences and engagement are independent of exercise figures.
Histograms live in memory until withdrawal or runtime exit. Only tests and
synthetic data generators (including the offline dashboard) inspect a snapshot.

Small counts and differences between successive snapshots can still reveal
individual measurements. Do not transmit the preview array. The [schema 3 experiment](telemetry-worker-plan.md) groups counters in a
single signed batch per save. These values are associated during processing.
The server retains individual bins and selected paired counts. The dashboard
withholds monthly paired cells below five observations. The synthetic batch
calendar is volatile and separate from preview storage. Review the policy and obtain fresh consent for any external
reporting. Start with fresh counters before enabling transmission.

### Phone delivery · synthetic Dev package only

Ordinary builds and the consent screenshot harness construct no sender.
The [Phase 5C package](telemetry-worker-plan.md#5c-verify-the-packaged-sender)
combines the sharing consent flow with a generated synthetic transport.
An eligible save triggers a pair of authenticated requests. A save or successful Strava upload can retry one pending submission.
The packaged test uses a simulated HTTP bridge and a local Worker. The calendar stays in the phone
counter engine. The sender has access to a [bounded submission list](telemetry-worker-plan.md#5f-retry-interrupted-submissions) separate from workout records.

The sender accepts individual increments from the counter engine. It never
reads snapshots, activity history or Strava settings. Regenerate the approved
phone labels with `node tools/build_telemetry_bins.mjs` when changing the
Worker vocabulary. The backend test suite checks exact agreement.

The earlier schema 2 test sender works as follows.

- Group increments by metric and sport, up to 16 bins and 64 counts per
  request. The in-memory queue holds 96 waiting reports at most. Excess
  increments and unsent counts at runtime exit can be lost.
- Check permission before queueing and again before sending. Reset clears
  queued work and attempts to abort any active request. It cannot recall a
  report already received by a server.
- Process one report at a time outside workout saves, AppMessage
  acknowledgements and Strava callbacks. The pilot obtains a separate
  server challenge before signing each report. The shipping bundle
  contains neither a telemetry endpoint nor an unsigned HTTP fallback.
- Expect 204. Discard ambiguous outcomes and back off for a minute, including
  on 429. The watchdog covers both requests for ten seconds. Authentication
  rejection or a visible redirect suspends delivery for this runtime.

The one-second timer in the transport test is for pacing requests only.
Reports from one workout could still arrive together. Before live use,
address timing and sparse counts, reset local calendar state and require
new consent. Test phone networking and session lifetime on a real device.

### Exercise distributions

Values round to the nearest step, with half steps rounded up, unless a range
is specified. Range boundaries include the lower value and exclude the upper.

| Metric | Categories |
| --- | --- |
| activity | One count per completed eligible workout, by sport |
| distance | Below 1 km use 250 m steps, then 1 km below 20, 2 km below 50, 5 km below 100, 10 km below 200, then 200+ |
| pace | Moving seconds per km in 10-second bands. Running covers 3:00 to 15:00 and walking 6:00 to 30:00. Each sport has faster and slower overflow categories |
| speed | Cycling average moving km/h, nearest 1 from 5 to 50, with under 5 and 50+ categories |
| moving_duration, elapsed_duration | Minutes in steps of 1 below 10, 5 below 120, 15 below 240, 30 below 480, then 480+ |
| pauses | Completed interruptions, 0 through 5, 6–10 or 11+ |
| paused_percent | Nearest 5 percentage points when elapsed time is positive |

Pace and speed use moving seconds and distance in metres before binning.
Zero distance or moving time omits pace and speed. The mandatory final pause
and time spent confirming the save do not count as an interruption.

### Local calendar counters

`usage_periods.js` uses the UTC save day, Monday-based week and month. It
retains numeric period indices and running counts, not exact timestamps or
a list of days. Current weekly totals sum rounded minutes and tenths of a
kilometre per sport. The first later launch or eligible save closes expired
periods once. Inactive periods are omitted. Users who never return cannot
contribute their final period totals.

- First save of each week and month increments active installations and
  consecutive active periods (capped at 52 weeks and 24 months).
- First sport, weekday, months since first opted-in workout (24+), return
  interval (0–14 days, 15–30 or 31+), monthly milestones 5/10/20 and
  lifetime milestones 1/2/5/10/25/50/100 describe engagement.
- Daily activity counts cap at 4+, weekly at 15+ and monthly at 31+.
  Weekly and monthly active days count distinct UTC days.
- Weekly moving time rounds to 30 minutes (1200+). Weekly distance per sport
  rounds to 5 km (300+). Monthly sports and most frequent sport include ties.

These measure participating installations. Reinstalls, clock changes,
withdrawal, runtime restarts and missed messages affect estimates.

### Features and reliability

- Route and kilometre views count once per recording. Their durations use
  under 5, 5–14 and 15+ second bands. History, details and the button guide
  count once per runtime. Identical signals can coalesce between watch ticks.
- At an opted-in launch, count version, motion mode and Strava enabled,
  configured and auto-upload flags separately. Phone OS is omitted unless
  the platform explicitly identifies Android, iPhone or iPad.
- GPS search counts the first lock, error or cancellation and buckets lock
  time at 5/15/30/60 seconds. Gaps and recoveries use none, one or multiple.
  Connection loss counts on reconnection, so permanent losses are missed.
- Save failures, recovery offers, resumes, direct saves and discards count
  independently. TCX records preparation success or failure, not file saves.
  Strava counts retries and transitions to uploading, uploaded, failed or
  unconfirmed. Intermediate processing polls are excluded.
