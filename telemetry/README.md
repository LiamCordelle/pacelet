# Pacelet telemetry service

Ordinary local builds keep optional statistics on the phone. Store builds
from 0.10.0 enable delivery only after opt-in in phone settings. From 0.11.0
the user can explicitly include up to ten saved activities once. Each import
uses a fresh signed submission with only history metrics. Live and historical
distributions remain independent in D1 and the Activities dashboard.
Local development and the deployed service have separate configurations.
The default `wrangler.jsonc` uses a local placeholder database and enables
synthetic reports and token-protected reads for testing.

## Isolated authentication pilot

Run `npm run pilot:check` after `npm ci` on Node 24. The check creates a
temporary local D1 database, applies the standard migrations and
`pilot/schema.sql`, generates short-lived test keys and runs Wrangler on
loopback. It uses the reserved host `pacelet-pilot.invalid` and mock Access
context in `wrangler.pilot.jsonc`. Do not deploy this test configuration.
See the [protocol and limitations](../docs/telemetry-auth.md). The
unsigned local API below is a separate fixture used for counter tests.

The separate cloud pilot uses `wrangler.edge.jsonc` with no HTTP targets.
See the [Access test checklist](../docs/telemetry-auth.md#cloud-pilot-checkpoint).
The local test suite rehearses this flow without reaching the pilot hostname.

## Deployed service

See [monitoring and emergency shutdown](OPERATIONS.md). Start with the
read-only `npm run ops:status -- --expect-live` during the launch window. The default `npm run ops:stop` is a dry run.

Keep `wrangler.production.jsonc` private. The public
`wrangler.production.example.jsonc` uses fixture names and a dummy D1 ID.
For a separate deployment, copy the template to the private filename,
choose your own Worker name and bind your EU database named with the same
name followed by `-eu`. Never commit a populated deployment file. Cloudflare confirmed EU jurisdiction and
initial placement in Eastern Europe. The [D1 jurisdiction](https://developers.cloudflare.com/d1/configuration/data-location/)
restricts where D1 runs and persists the counters. Worker requests and
downloaded dashboard files are outside that restriction. The original
database in Oceania was empty at cutover and is unbound.

Check `npx wrangler d1 info DB -c wrangler.production.jsonc --json` before
changing the production binding. Verify the UUID matches the config and
`jurisdiction` is `eu`. A region name alone cannot confirm the restriction.
For a replacement database specify `--jurisdiction eu` at creation.

- The production configuration defaults to maintenance only. The 0.10.0
  launch enabled the public route and collection for the store credential.
  Preview URLs remain disabled. Check the operations guide before redeploying.
- The daily sweep runs at 03:15 UTC. Database recovery copies and downloaded
  snapshots have separate lifetimes from live tables.
- With Node 24 and Wrangler signed into the correct account, run
  `npm run dashboard:remote` here to query D1 directly and create
  `pacelet-dashboard-remote.html`. It reads the retained counters once.
  No Cloudflare login or token is embedded. Keep this file and CSV exports
  private. Anyone with the file can read the data.
- Wrangler has account-level Worker script and D1 write permissions. The
  dashboard command uses only SELECT. Avoid granting that login to viewers.

For a deployment, check the account with `npx wrangler whoami`, run `npm test`
and review `npx wrangler deploy -c wrangler.production.jsonc --dry-run`.
Check any pending SQL before applying it remotely. From this directory the
commands for an approved update are

```sh
npx wrangler d1 migrations apply DB --remote -c wrangler.production.jsonc
npx wrangler deploy -c wrangler.production.jsonc
npx wrangler deployments status -c wrangler.production.jsonc
```

The deployed [production entry point](src/production.js) falls back to
[closed responses](src/closed.js) while collection is off. Enabling the
flag alone cannot accept data. Delivery also needs the two secret paths,
an issuer key, an expiry and an enabled release with separate credentials.
Only signed schema 4 submissions are accepted. There is no stats endpoint.
Migration 0003 adds replay reservations, daily budgets and retry receipts.
An hourly sweep removes expired temporary records. The daily job also rolls up
reviewed counts. Never deploy the unsigned local fixture as the sharing service.

Run `npm run soft-launch:check` to build both app identities in a temporary
directory with disposable keys. Only a fixture host is allowed. The test
intercepts phone requests and runs them through the production entry point
in Miniflare. It does not install or publish either package. The ordinary
SDK build still contains no sender. See the [rollout notes](../docs/telemetry-worker-plan.md#phase-7).

## Private release staging

Keep the real Wrangler file, the entire ignored `.wrangler/` directory and
PBW archives out of source control and GitHub release attachments. The retired
Access pilot uses a reserved invalid hostname. Public tests use the example
production config. The dashboard and remote operator commands use the private
production file. Keep a secure local copy of that file for recovery.

On a fresh closed deployment `node packaging/stage.mjs prepare` creates
owner-only client configuration, checksums and two private candidates in
`.wrangler/staged-release/`. The candidates use the current manifest version.
Never install the store candidate as a test. The shared credentials in a
distributed package can be extracted. They are not account credentials.

Only for initial provisioning with a verified explicit account,
`node packaging/stage.mjs provision-closed` creates the issuer in memory
and sends secrets to Wrangler via stdin. Both releases are disabled and
already expired. Neither staging action enables collection. Do not repeat
provisioning to verify it. Use `node packaging/stage.mjs verify` to check
the archives offline and read the binding names and closed route state.
Secret values cannot be read back. Verify actual delivery in the separate
authorised test window.

Before sharing source, run `npm run public:check` here with the private
staging directory present. It checks the Git-visible tree and staged changes
for known deployment values and PBW filenames. It cannot inspect external
attachments, screenshots, old forks or arbitrary encoded material. Never
publish logs or the private deployment folder. Network observers and people
who install the app can still learn the hostname.

## Local development

From this directory use Node 24 (the pinned version is in `.nvmrc`).

```sh
nvm use
npm ci
npm test
npm run migrate
npm run dev
```

The test suite uses isolated Miniflare databases and the real phone fixture
generator. The migration command targets only Wrangler's local database under
`.wrangler/state`. The dev server binds to 127.0.0.1:8787. Stop it with Ctrl+C.
Neither path requires a Cloudflare account. Use synthetic inputs only.

## Offline dashboard

After installing dependencies, run `npm run dashboard` and open
`pacelet-dashboard.html` in Firefox. The demo uses two years of fictional
activity processed by the phone counter code. It works offline. Filter by
month, open Activities to change sport and band width, or select Show peak.
CSV exports all aggregate bins in the date range at their original precision.
The sport selector affects the exercise charts only.

Run `npm run dashboard:check` to rebuild and exercise the five views, date
filters and CSV totals in an isolated headless browser. Set `CHROME_PATH`
to a Chromium executable if needed. Screenshots go under `.wrangler/check/`.

For a private snapshot, start the local Worker with a stats token as described
below. In a second terminal in this directory, run
`node --env-file=.dev.vars dashboard/build.js --local` or export the same
`STATS_TOKEN` and run `npm run dashboard:local`. This reads only the local
Worker on port 8787 and writes `pacelet-dashboard-local.html`. Rebuild to
refresh. The HTML excludes the token but anyone with the file can read every
embedded count. Keep snapshots and exports private. The dashboard itself is never hosted.

## Local API

- `GET /health` returns a minimal liveness check. It does not test D1.
- `POST /v1/report` accepts **one** schema 2 histogram as JSON. A successful
  write returns 204. The server never receives an array of workouts.
- `GET /v1/stats?metric=pace` returns one metric across all retained periods.
  Supply `Authorization: Bearer <STATS_TOKEN>` from a trusted local client.
  Missing, short or wrong tokens receive 401. For local reads put a random
  token of at least 32 characters in the ignored `.dev.vars` file as
  `STATS_TOKEN=...` before starting Wrangler. Never bundle this secret in
  the watchapp, phone JS or client-side dashboard code.

A single synthetic increment can be submitted with

```sh
curl -i http://127.0.0.1:8787/v1/report \
  -H 'Content-Type: application/json' \
  --data '{"schema":2,"metric":"pace","activity":"running","bins":{"4:40-4:49/km":2}}'
```

New reports are pending. A read for that metric initially returns empty
rows. After acceptance the result looks like

```json
{"schema":2,"metric":"pace","periods":"utc-month","rows":[
  {"period":"2026-12","activity":"running","bin":"4:40-4:49/km","count":2}
]}
```

The server validates the [phone vocabulary](../docs/telemetry-architecture.md)
and sport combinations before writing. Only the app_version metric accepts
version strings. Add each approved app release to the allowed versions in
`src/validation.js` and run the phone fixture test before release.
Request limits are 4096 bytes, 16 bins, and 64 total increments. Each count
must be a positive integer. Query parameters, unknown fields and unsupported
bins fail validation. Responses use 400 for invalid reports, 413 for oversized
bodies, 415 for unsupported media, 429 for the shared rate limit and 503 for
disabled collection or service failure. No request data is echoed.

## Storage and limits

### Review and recovery

Reports increment one UTC receipt day's volume and separate daily bins in
one transaction. There are no per-request records. The dashboard, CSV and
stats endpoint read only `accepted_counters`. The remote snapshot flags
pending, quarantined, omitted or excluded intervals across all dates.

- Reports stay pending for the rest of their receipt day and the following
  UTC day. At the next daily sweep a normal day becomes accepted.
- Production thresholds in `src/batch.js` quarantine a day above 900
  reports or 35,000 total increments, or above 800 increments in a single
  metric/sport/bin at review. These are uncalibrated alarms. Legitimate
  growth can trigger them and low-volume manipulation may pass. A day
  includes all contributors. Quarantine also withholds genuine counts.
- At the first sweep more than 28 UTC date boundaries after receipt, accepted
  days merge into weekly/monthly totals. Quarantined bins are discarded and
  leave only a missing-day marker. Individual day recovery then ends.
  The sweep and rollup are atomic. Rerunning them cannot count a day twice.

Run these from this directory with Node 24. Use `--local` for test data.
The list and retention commands are read-only. To investigate a real anomaly, inspect
the list first, then run the appropriate single action and rebuild the
private dashboard. Dates below illustrate syntax.

```sh
node review.js --remote list
node review.js --remote quarantine 2026-12-10
node review.js --remote accept 2026-12-10
node review.js --remote exclude 2026-12
node review.js --remote restore 2026-12
npm run dashboard:remote
```

Acceptance requires a closed day past the waiting period. It overrides the
automated alarm. Exclusion and restoration operate on a monthly reporting
key (YYYY-MM) or a Monday weekly key (YYYY-MM-DD). They affect only the
specified key. If needed, exclude overlapping weeks as well as a month.
Exclusion hides counts without rewriting them. Previously generated HTML
and CSV files stay unchanged. Treat them as sensitive, especially small bins.

### Operational limits

The disabled phone client queues increments separately from cumulative
snapshots. After changing the vocabulary, regenerate its allowed labels with
`node ../tools/build_telemetry_bins.mjs` and run both test suites.
The [schema 4 workout sender](../docs/telemetry-worker-plan.md#5f-retry-interrupted-submissions) uses short-lived receipts to prevent double counting on retry. Earlier payloads have no submission ID.

Periods use server receipt time. Weekly metrics use the UTC Monday date.
All others use the UTC month. Late delivery can shift period attribution.
The standard window is the current UTC month and the preceding 23 months.
A week that spans two months belongs to its Monday’s month. After that
window only explicitly reviewed periods can remain, and counts below five
are always removed. The dashboard and CSV support older periods. Suppression
can affect totals, ratios and trends. Missing values may mean withheld data.
See the [retention procedure](OPERATIONS.md#long-term-aggregates).
Apply migration 0004 before deploying the updated Worker. The scheduled
handler prunes at 03:15 UTC. Local Wrangler does not automatically fire cron.

Set COLLECTION_ENABLED to the string false to suspend writes. One shared
rate-limit key avoids tracking visitors by IP. Both configurations use a threshold of
120 submissions per minute per Cloudflare location. It is a burst control, not a global quota or
protection against forged statistics. The handler uses no network metadata
and writes no application logs. Hosting-level logging, access controls and
cost limits need review before accepting real reports.

Private reads include low counts for local testing. Before external delivery,
address sparse categories, timing correlation and fresh consent. Never send
the [combined preview array](../docs/telemetry-examples.json) as a report.

### Signed batch pilot

Run `npm run batch:preview` for the fictional inputs, `npm run batch:budget` for
a calendar simulation, and `npm run batch:check` for the signed loopback test.
The loopback pilot applies all standard migrations plus `pilot/schema.sql` for the legacy pilot budget. See the
[plan and synthetic results](../docs/telemetry-worker-plan.md#3-check-privacy-and-capacity-before-real-data).
The private dashboard includes accepted individual bins. Paired cells below
five observations per UTC month are excluded before HTML and CSV generation.
Raw D1 remains accessible to the operator. The older `npm run capacity:check`
compares schema 2 approaches only. External delivery remains off.

### Packaged Dev check

Run `npm run package:check` to build the ordinary and synthetic Dev apps in
temporary projects, verify the archives and test a fictional save against
local D1. See [Phase 5C](../docs/telemetry-worker-plan.md#5c-verify-the-packaged-sender)
for prerequisites and coverage. The retained `build/phase5c/pacelet-dev.pbw`
in the repository root uses a reserved .invalid hostname and disposable
credentials. It is an offline test artifact. Do not distribute it.

The same command runs [Phase 5D failure checks](../docs/telemetry-worker-plan.md#5d-test-failure-handling-in-the-packaged-app)
with simulated phone APIs and a local Worker. No Cloudflare login, physical
watch or real Strava account is needed.

Run `npm run simulation:check` for the [Phase 5E watch simulator](../docs/telemetry-worker-plan.md#5e-test-physical-devices).
It checks each workout against mocked HTTP, then builds a reusable offline
Pacelet Dev package without a sender. It does not deploy or install anything.

### Emulator delivery checks

Run `npm run emulator:check` here with Node 24, the installed telemetry
dependencies and the Pebble SDK with Emery and QuickJS pypkjs. Allow several
minutes. This stops existing Pebble emulators and installs a simulation-only
Dev PBW in Emery. It does not wipe the emulator, install on a phone, deploy
anything or need a Cloudflare login.

The harness starts the same Miniflare Worker and local D1 schema used by
the package tests. A temporary Python import hook passes only the Dev
simulator's reserved .invalid requests to the Worker through a private
temporary directory. The Worker still verifies the original signed request.
No app code is changed for this bridge. The hook supplies settings responses
through the phone's webviewclosed event, bypassing the settings UI.

The harness drives the watch buttons, checks phone save summaries and
request counts, and captures screens under
`screenshots/emulator/telemetry/`. It simulates a lost connection, a lost
acknowledgement after commit, a rejected credential and exit during an
outstanding challenge. Run `npm run emulator:check -- --exit-only` to check that a subsequent save recovers the interrupted submission. A preference change clears the queued cooldown
work between scenarios. The test never changes the computer's connectivity.
It removes temporary credentials and stops the emulator on exit. After an
interruption, verify shutdown with `pebble kill --force` and check for
remaining QEMU and pypkjs processes.
