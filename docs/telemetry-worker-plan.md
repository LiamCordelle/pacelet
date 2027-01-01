# Pacelet telemetry with authentication inside the Worker

**Phase 5F recovered an offline workout on Android with a physical Pebble.** The temporary Worker and EU database have been removed. The [Access pilot](telemetry-auth.md) remains closed as a reference. Only the simulation build can target an expiring device test Worker.

## Phase 7 launch history

- **7A deployed closed.** Applied migration 0003 to the EU D1 database. Worker
  version `aade68a0-8cee-4be2-8ff8-599cd36d8231` has collection, workers.dev,
  previews and Logpush off. No tails were configured. The settings API omitted
  observability, so recheck the dashboard before activation. Both cleanup
  schedules were present. No live release credentials were provisioned.
- **7B tested locally.** The isolated settings-only profile skips the watch
  invitation and rejects watch grants. A phone settings opt-in starts a fresh
  scope 4 record. Old local and Dev grants are ignored. An explicit refusal
  survives, while an untouched default remains undecided. The temporary store
  package is for offline verification only. No release artifact was published.
- **7C in review.** The policies and [store draft](../store-assets/soft-launch-draft.txt)
  direct privacy requests to Contact Developer and general questions to
  GitHub Issues. Verify the [remaining disclosures](telemetry-review/release-readiness.md#before-a-real-data-pilot)
  before publication.
- **7D rehearsed.** [Operator checks and emergency stop](../telemetry/OPERATIONS.md)
  passed the local rehearsal. Read-only Cloudflare checks confirmed a closed
  route and EU binding. The API omitted the logs and traces settings.
  No live shutdown, external probe or recurring alert was performed.
- **7E.1 verified on 2026-12-24 UTC.** The version listed under 7A served
  100% of the deployment. Production Settings showed Logs, Traces and Issues
  off and no export destinations. The Domains tab showed both public and
  preview URLs off and no custom domains or zone routes. The API confirmed
  collection disabled, Logpush off, zero tail consumers, the EU D1 binding
  and both maintenance schedules. No overdue cleanup was reported. The
  dashboard confirmed Workers Free, with [seven days of D1 recovery history](https://developers.cloudflare.com/d1/reference/time-travel/).
  This does not establish how long Cloudflare keeps operational metadata.
  The CLI still flags absent observability fields. Repeat the dashboard check
  after deployment changes. No Cloudflare settings changed during review.
- **7E.2 signed off by Liam.** Prior testing of Contact Developer on other
  Pebble projects was accepted. No Pacelet test message was sent.
- **7E.3 ready for review.** The [notice and operating assumptions](telemetry-review/notice-review.md)
  cover the settings-only release. Reviewed anonymous totals can outlast the
  default window after migration 0004 and deployment. The same rules apply
  to downloads. Review the consent evidence limitation before collecting data.
- **7E.4 staged closed on 24 December 2026.** Migration 0004 applied.
  Two private 0.9.1 candidates passed offline signing and withdrawal checks.
  The Worker has four secret bindings. Both releases were provisioned disabled
  with zero expiry. No routes opened. The initial window choices are 30 minutes
  for Dev and 14 days for the store, starting only at activation. Only one
  audience can be authorised at once. See [private staging](../telemetry/README.md#private-release-staging).
- **7E.5–7E.6 published on 24 December 2026.** We skipped another
  physical Dev run after the earlier Android tests. The production dashboard
  showed Logs, Traces and Issues off before activation. The first activation
  rolled back automatically. The retry accepted the store challenge and
  rejected Dev without submitting a workout. The public listing confirmed
  0.10.0. See the [collection deadline](../telemetry/OPERATIONS.md).
- **0.11.0 published on 24 December 2026.** The settings-only release adds
  a one-time option to include up to ten saved activities. The phone submits
  these only on an explicit selection. Future-only sharing remains scope 4.
  The Worker accepts both store versions within the original collection window.
  Before the physical test, the live daily activity tables contained no
  current or imported workout counts.
- **Phase 8 · Pacelet 0.14.0.** The [watch invitation](telemetry-review/README.md)
  follows a confirmed save for people without a decision. Scope 4 preserves
  previous choices. A new run arrived from the 0.13.1 store build. The existing
  collection deadline remains 7 January 2027 at 07:07:13 UTC.

## What we want to learn

Can we collect useful aggregate exercise counts without giving the maintainer a routine log linking source IPs to reports? Can we reject casual submissions and duplicates while keeping the watch usable if the entire telemetry service goes offline?

A shared release credential proves possession of that credential. It cannot prove a genuine installation, a real workout or one contributor per person. Report participating activity counts and estimates of active installations as such. Never label them unique people.

## 1. Test authentication locally

Start from the [pilot Worker](../telemetry/pilot/worker.js) and [phone transport](../telemetry/pilot/phone.cjs). Extract shared challenge and report checks. Give the new pilot its own entry point and disabled configuration. The existing Access Worker must continue to require its audience, even if configuration is missing.

- Only accept HTTPS POST requests to the configured host and two exact paths. Reject unexpected inputs before expensive work. Return minimal errors without reflecting input.
- Require a revocable, release-specific application credential in a header on both calls. Check it before issuing challenges or spending the shared allowance for valid clients. Keep the credential out of URLs. Do not use the Cloudflare account token or the old Access token.
- Retain short-lived, server-authenticated challenges. Only the Worker holds the issuer key. Retain the separate release key for HMAC-SHA-256 over the destination, method, exact path, challenge and report bytes. Bind both requests to the same release group. No fallback to unsigned reports.
- Keep the body size limit, allowed metrics and bins, atomic replay reservation, daily budget and pending counters in D1. Reject missing or revoked credentials before reading report contents or touching D1. Keep routine replay cleanup separate.
- Use disposable keys. Test wrong credentials, disabled releases, wrong destinations, changed bodies, expiry, oversized input, concurrent duplicates, budget exhaustion and shutdown. Verify rejected submissions leave counters unchanged and a valid pair increments once.

### Reproducing the local check

From `telemetry/` with Node 24 and dependencies installed, run `npm test`, `npm run direct:check` and `npm run pilot:check`. Both checks use loopback, disposable keys and temporary local D1 storage. They run the phone code with simulated HTTP in Node and, when available, JavaScriptCore and Chromium. The direct check requires no Access credentials.

The [direct entry point](../telemetry/pilot/direct.js) accepts only `pacelet-pilot.invalid`. Its [configuration](../telemetry/wrangler.direct.jsonc) has no public route, live database ID or credentials. The test harness supplies an overall switch, deadline and server-only issuer key. The `RELEASES` secret maps each release label to an independent bearer credential, report key, permitted scope, enabled flag and expiry in milliseconds. The phone receives only its own release label and two client credentials. Never put the registry in the app.

The [shared protocol](../telemetry/pilot/protocol.js) authenticates and counts one metric at a time. A fictional signed report body looks like this.

```json
{"schema":2,"metric":"distance","activity":"running","bins":{"5km":1}}
```

An invalid credential returns 401 before the valid-client rate limiter. One valid delivery returns 204 and an exact replay returns 409. The authenticated count stays pending review. Each request would still invoke the Worker in a live deployment. Tests do not establish actual mobile bridge behaviour, provider logging or resistance to clients holding both release credentials.

## 2. Prove packaging works

Use an isolated build copy and a generated, untracked configuration. Ordinary builds stay local-only. A requested telemetry release with missing or invalid configuration must fail the build.

- Choose a non-descriptive Worker name and paths per deployment. Keep the deployment suffix stable unless deliberately migrating. Check the account's workers.dev suffix for identifying text. Random paths do not reduce invocation costs.
- Keep endpoint details and release credentials out of tracked client code. Use a supported authenticated encryption library for the configuration, with fresh build-time randomness and a unique wrapping key per package. Base64 is only a transport encoding. Minify the phone transport. Do not invent a custom cipher.
- The wrapping key ships in the same package. Assume recovery is possible. Keep server-only secrets, database access and management credentials completely outside the build. A new wrapping key does not revoke a leaked release credential.
- Verify consent before unpacking, validate configuration, reject redirects and discard references after use. JavaScript cannot guarantee memory erasure. Avoid plaintext logs, persistent storage and published source maps.
- Unpack the PBW and scan every member, build log and distributable for test plaintext and privileged material. Verify a corrupted configuration stops delivery. Measure bundle size, startup time and memory on both phone engines before choosing the library. If unsupported, stop for review.

### Reproducing the packaging check

Run `npm run package:check` from `telemetry/` after `npm ci` with Node 24, the Pebble SDK, Python 3.9+, unzip, the macOS JavaScriptCore shell and Chrome. Set `JSC_PATH` and `CHROME_PATH` for nonstandard paths. The [build harness](../telemetry/packaging/check.mjs) creates one ordinary and two Dev copies in temporary directories. It leaves the production manifest and release PBW untouched. The only retained package is `build/phase5c/pacelet-dev.pbw`. Only use the output of a successful run. Never publish this test build.

The [packager](../telemetry/packaging/build.mjs) creates a fresh synthetic fixture, uses TweetNaCl secretbox with a random 32-byte key and 24-byte nonce, Base64-encodes the result and bundles the phone code with esbuild. The [phone module](../telemetry/packaging/sealed.cjs) accepts only a reserved `.invalid` hostname and two distinct generated paths. It loads the libraries after permission, authenticates the configuration before parsing it and clears the decrypted byte buffer. No real release inputs are accepted. The wrapping key remains recoverable from the PBW.

The harness checks both app identities in appinfo.json and the compiled watch binaries. It scans SDK output and all uncompressed PBW entries for the generated values, including the SDK source map before removal. All comparison archives omit maps. The Dev archive includes library notices. The ordinary build has no synthetic transport. The isolated Dev app attaches the sealed sender to its normal save queue. Its destination is reserved for testing.

The [offline checks](../telemetry/packaging/engines.mjs) run the extracted phone JS in Node, JavaScriptCore and Chromium with simulated Pebble APIs. They exercise startup, denied permission, a fictional exchange and a damaged configuration fragment. Unit tests also cover changing either endpoint, secrets, withdrawal and visible redirects. The packaged sender uses a mock HTTP bridge with an independent Node signature check. The two Wrangler loopback checks separately exercise the shared signing code with the Phase 1 paths. No claim about redirect handling inside a real phone bridge follows from checking the final response URL.

The original Phase 2 baseline measured 229,552 bytes for the ordinary PBW and 268,690 for Dev. Five-run desktop medians follow. Memory columns represent different measurements and should only be compared within a row.

| Engine and memory measure | Ordinary startup | Dev startup before consent | First simulated send | Ordinary memory | Dev before consent | Dev after send |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JavaScriptCore process footprint | 2.38 ms | 2.54 ms | 2.60 ms | 11.11 MB | 11.42 MB | 17.91 MB |
| Chromium JS heap | 2.00 ms | 2.50 ms | 2.40 ms | 2.09 MB | 2.31 MB | 2.94 MB |

Startup covers JavaScript evaluation through the simulated ready handler. The first send includes opening the configuration and signing, without network latency. These figures include test harness overhead. Check the JavaScriptCore memory increase on real hardware before release. The desktop process measurement alone cannot establish retained phone memory.

## 3. Check privacy and capacity before real data

### 3A. Review one signed batch per save

The [four fictional payloads](telemetry-batches.json) show exactly the JSON bodies before signing. The outer names are for review only. Each value is a separate submission. From `telemetry/`, run `npm run --silent batch:preview` to reproduce them. Size is the compact UTF-8 body without headers, signatures or the challenge response.

| Example | Fictional input | Selected counters | Entries | Bytes |
| --- | --- | --- | ---: | ---: |
| Running | 5.23 km in 1,496 moving seconds | 5 km, 4:40–4:49/km, one pause | 28 | 1,500 |
| Walking | 3.64 km in 2,530 moving seconds | 4 km, 11:30–11:39/km, one GPS recovery | 28 | 1,495 |
| Cycling | 32.78 km in 4,850 moving seconds | 32 km, 24 km/h, no pauses | 26 | 1,408 |
| Usage only | History, activity details, button guide, two reconnections and TCX preparation | No exercise measurements | 11 | 563 |

Each exercise example uses a fresh fictional installation. Settings, app version, platform and habit bins are visible alongside the exercise in the same request. The receiving service can associate them in memory, even though the proposed database retains independent counters. The activity weekday is included. No exact workout timestamps, position, heart rate, steps, personal identifiers, Strava credentials or workout files enter the body. The request still has network metadata and release-level authentication headers.

The [batch builder](../src/pkjs/telemetry_batch.js) accepts allowed increments only, merges identical metric, sport and bin combinations and sorts them before serialisation. Counter values are positive integers up to 64. A batch is capped at 48 distinct entries, 128 increments and 8 KiB. Invalid or overflowing input discards the affected batch, never a partial workout. A busy synthetic save including calendar rollover and prior weekly totals for three sports used 44 entries.

Successful saves seal one batch immediately and queue it on the next event-loop turn. There is no sampling or random delay. A later Strava result can join a future batch. A separate usage-only checkpoint is explicit in the harness and cannot split an in-progress workout. The phone keeps at most four waiting batches in memory plus one in flight. Shutdown, overflow, withdrawal and ambiguous failures can lose counts. No telemetry is read from saved activities or the local preview snapshot.

The [local client](../telemetry/pilot/phone.cjs) requests a challenge at `/v3/challenge` and signs the exact body for `/v3/report` under the `pacelet-v3` domain. Tests use a simulated HTTP bridge on a reserved invalid hostname. The live app still supplies no sender. Eligible saves create reports. Successful Strava uploads can also trigger a pending retry. Usage-only checkpoints are synthetic fixtures.

### 3B–3E. Validation, calendar, charts and budget

Run `npm test`, `npm run batch:check`, `npm run batch:budget` and `npm run dashboard:check` inside `telemetry/`. The [batch Worker](../telemetry/pilot/batch.js) requires a separate batch release. The [validator](../telemetry/src/batch.js) checks the compact body, vocabulary, duplicates, counts, sport, saved status and required workout fields. All bin updates, review totals, budget and replay reservation share a [D1 transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/). Tests include a failure on the last write, concurrent replay, exhausted budgets and quarantine. Schema 2 credentials cannot authorise a batch.

The examples and 100 fictional saves cover all 45 input metrics, including calendar boundaries. Settings can accompany the next save. Calendar summaries can include earlier sports. In the harness the batch calendar lives in memory separately from the local preview. Denied permission or reset clears it. The isolated Dev app now uses a persistent calendar as described in Phase 5B. Never migrate preview totals.

The Worker derives distance by pace for walking and running, distance by speed for cycling, and sport by UTC weekday. Month and sport remain visible for the distance tables. No full workout row is written. The private dashboard and CSV include accepted individual counts, but suppress each paired cell below five observations per UTC month before combining months. Dots can mean zero or withheld. Marginal counts and repeated snapshots may allow inference. Five observations can come from one person. The operator can still read the underlying counters.

| Fixture | HTTP calls | Logical row writes |
| --- | ---: | ---: |
| Run | 2 | 33 |
| Walk | 2 | 33 |
| Ride | 2 | 31 |
| Usage only | 2 | 14 |

A maximum schema 3 batch costs at most 53 logical writes including two derived cells. The schema 4 retry receipt and expiry index bring that to 55. A UTC day stops at 1,000 batches or 40,000 logical writes, whichever comes first. More than 900 batches, 35,000 input increments or 800 observations in one bin quarantine the day for review. A popular bin can trigger review during legitimate growth. Staging remains pending for a full quiet day. Database maintenance, unsuccessful transactions and schema setup can add metered work. The counter budget cannot bound total provider charges or invocations. At 1,000 successful pairs, 2,000 calls would use 2% of the shared [Workers Free daily allowance](https://developers.cloudflare.com/workers/platform/limits/). Check [D1 usage](https://developers.cloudflare.com/d1/platform/pricing/) independently. Invalid traffic can still exhaust shared capacity before any Worker check runs.

### Earlier single-metric comparison

The following measurements are the historical schema 2 baseline. The sampled modes and delayed delivery are retained as test fixtures. Their capacity estimates do not apply to schema 3.

Run `npm run capacity:check` in `telemetry/` on Node 24. The [offline comparison](../telemetry/pilot/capacity.mjs) exercises the phone counter engine and queue with a virtual clock. The [reduced sender](../telemetry/pilot/reduced.cjs) is an isolated experiment. The ordinary app still sends nothing. No preview counts may be reused when switching modes.

#### Historical request budget

Each accepted histogram needs one challenge and one signed submission. A first 5 km run created ten exercise, save and GPS histograms and eight calendar, milestone and habit histograms. Settings, GPS lock and a route view contribute nine more in the expanded scenario. Sending the entire set in one body would disclose an individual session.

| Mode | First save | With settings, GPS lock and route view | Three saves an hour apart | Two saves queued together |
| --- | ---: | ---: | ---: | ---: |
| Original baseline | 36 | 54 | 86 | 38 |
| Weekly usage | 2 | 2 | 2 | 2 |
| Sampled exercise | 2 | 2 | 6 | 4 |
| Detailed exercise | 4 | 4 | 12 | 4 |

These are HTTP calls in the specific synthetic examples with enough time to finish, not universal multipliers. The direct Worker tests independently counted calls and checked D1 for an expanded first save. The baseline remains reproducible using the Access reference pilot.

- **Weekly usage** is the recommended first test. Only the first qualifying save per UTC week emits a signal. It measures participating installations that saved something. Reinstalls and state resets can inflate it. Missed delivery can lose the whole week's signal. No sport, distance, pace or launch frequency is included.
- **Sampled exercise** is my preference for a subsequent exercise experiment. Each save independently picks either distance or pace (cycling speed) with equal probability. Sport accompanies the chosen metric. Zero distance or time can prevent a rate sample. Never replace a missing rate with a distance. Use separate sample denominators. Small samples will be noisy.
- **Detailed exercise** keeps both eligible measurements, with randomised order and spacing. Either may be lost on exit. Even when separated, traffic timing and a rare sport may link them. Never infer pace at a given distance from these separate distributions.
- The release registry requires an explicit `usage` or `exercise` scope. Neither authorises both. The Worker checks the signed metric and total before D1. Sampling is a phone decision, not enforceable per workout on an anonymous service. Activity counts cannot be inferred by blindly adding the two histograms. The old local preview, including settings and habits, stays available locally.

#### Historical timing and bias

The queue waits 1–5 seconds before its first request, then spaces independent reports by 15–45 seconds after acknowledgement. Repeated increments of the same sport and metric coalesce up to four observations per report. Usage permits exactly one. The existing timeout, withdrawal, backoff and suspension behaviour remains. There is no persistent outbound queue.

1,000 seeded first-run simulations per mode, with each HTTP exchange taking 200 ms, gave these percentages of **chosen reports** acknowledged before the runtime ended. They exclude real network failures. A report without a reply might already have committed, so it is never retried. These are sensitivity checks, not estimates of real users' behaviour.

| Runtime after save | 2 s | 5 s | 10 s | 30 s | 60 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 5.6% | 16.7% | 38.9% | 100% | 100% |
| Weekly usage | 15.7% | 90.2% | 100% | 100% | 100% |
| Sampled exercise | 16.2% | 90.3% | 100% | 100% | 100% |
| Detailed exercise | 7.7% | 44.3% | 50% | 66.8% | 100% |

At ten seconds, sampled and detailed exercise each return one measurement per normal save. The detailed approach adds value for longer sessions, which may overrepresent people who linger after saving. Verify actual phone runtime survival on both platforms before committing to the delay.

#### Historical limits and response

Keep the existing 1,000 accepted reports per UTC day. At full delivery with no coalescing this covers 1,000 weekly signals, 1,000 sampled saves or 500 detailed saves. The shared burst limiter allows roughly 120 authenticated requests per minute per Cloudflare location. A single bin above 250 observations on a day quarantines that entire day, including a legitimate spike of weekly signals. Review before expanding the pilot. The 2,500-report and 5,000-unit alarms cannot be reached under the tighter direct caps.

1,000 successful pairs need 2,000 Worker calls. With one to four bins each, a successful report touches one replay, budget and review row plus one to four bin rows. That is 4,000–7,000 logical row writes per full day before indexes, failed attempts, maintenance and rollups. Check real metering separately. Free plan limits are [100,000 Worker requests/day](https://developers.cloudflare.com/workers/platform/limits/) and [5 million D1 rows read/day, 100,000 rows written/day and 5 GB total storage](https://developers.cloudflare.com/d1/platform/pricing/). [Rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) runs after invocation. Invalid calls and unused challenges can exhaust shared capacity. Do not run a live exhaustion test.

The old snapshot rules withheld each bin below five observations and waited two full days after its UTC week or month closes. Filtering precedes HTML and CSV generation. Five observations may come from one person. Sparse long-distance and fast pace bins will be underrepresented. Raw D1 rows remain available to the operator. Old exports, manual review changes and comparisons across snapshots remain risks. Preview fixtures and local reads are unchanged.

For a suspected leak disable the release, turn off ingestion and remove the public route if quota is at risk. Confirm closure externally, quarantine affected days, rotate both client keys and the server issuer key as appropriate, and review before re-enabling. Test the replacement release and a revoked one before reopening. Never fall back to unsigned ingestion.

**Review** — Reassess shared quota exposure using the batch measurements in 3E before opening a synthetic test route.

## 4. Run a short synthetic cloud test

Use a separate randomly named test Worker, isolated test D1, fresh keys, logging off, previews off, no Access policy on this test route and no public read interface. Confirm the active account and exact targets first. Set a short acceptance deadline and automate route removal even after failures. Expiry alone cannot protect invocation quota.

Check missing, invalid, valid, replayed and revoked submissions. Compare invocation counts with D1 writes. Inspect available metadata by field presence only, without exporting raw logs. Check Access logs, Workers analytics, observability settings and any available security events. Absence from the dashboard cannot establish provider deletion. Stop if routine account reports reveal sender IP or country. Remove the route, revoke keys, clean synthetic state and verify shutdown externally.

**Review** — Show actual metadata, costs and test outcomes. Liam may need to renew CLI sign-in in personal Firefox. No production changes.

### Synthetic results, 23 December 2026 UTC

The first preflight stopped before enabling a route because the settings API omitted the observability object. Cleanup returned 404. The second deployment explicitly disabled observability, invocation logs, traces and previews. Both service and script metadata omitted observability, showed Logpush off and had no tail consumers. The existing Access application targeted a different Worker.

The temporary Worker used two random paths, a five-minute expiry, disposable release credentials and a new EU D1 database with the two counter migrations, `pilot/schema.sql` and `pilot/batch.sql`. No scheduled tasks or read route were deployed. Four challenges returned 200 and four reports returned 204. Missing, wrong and revoked credentials and a changed report returned 401, an invalid signed body returned 400 and a replay returned 409. All 61 aggregate rows matched the four fixtures. The budget recorded 111 logical writes. Route and previews were checked disabled, the Worker and database were deleted, and an external POST returned 404.

The 05:52:00–05:52:25 UTC window showed 14 invocations under a deleted or unknown script label, matching the 14 observed requests. The name filter no longer returned a row. D1 analytics for the temporary database showed 178 rows read and 131 written including setup and verification. Allow for reporting delay. This small trial cannot establish sustained capacity.

Access returned zero entries in the window. The Workers invocation dataset rejected the clientIP and clientCountryName dimensions. There was no customer-owned zone for a zone security-events check. None of these findings establishes provider deletion or the absence of network metadata elsewhere. The Worker still receives network requests. A shared credential can be recovered, and someone holding it can submit plausible fabricated batches. Reassess both risks before external consent or release.

## 5. Test consent and devices

Keep the local preview separate. Ask for fresh permission before external reporting. Never upload preview counts or historical workouts. Explain what is sent, provider network processing, retention, withdrawal and limits on deleting pooled counts. Keep More and Off easy to find. Document the legal basis, processor and transfer review, private contact and retention decisions before release.

Test with synthetic data in Pacelet Dev using its separate UUID. Verify no network activity before consent, cancellation on withdrawal, bounded backoff, deduplication of ambiguous writes, redirects, offline operation and normal recording, export and Strava behaviour. Test the actual Android and iOS bridges before claiming compatibility. Close and verify any emulator after use.

### 5A. Review the invitation and policy

The [watch and phone preview](telemetry-review/README.md) and [proposed privacy policy](telemetry-review/PRIVACY.md) describe a future sharing build. The current app and its [local-only policy](../PRIVACY.md) remain in sync. Sharing requires new consent. Declines stand. Even after opting in, the workout that triggered the invitation stays private.

Before shipping, confirm retention for exports and provider records, the lawful basis, transfers, the rights process and a private contact. Replace the draft label with the effective date when the new policy goes live.

### 5B. Fresh consent and withdrawal

The isolated Dev build has the reviewed wording and scope 3. Normal builds remain on the local preview (scope 2). The phone and watch ignore old acceptances and keep refusals. Only phone settings can reverse an existing decision. A delayed preview reply, pending watch Yes or unchanged form cannot grant sharing permission.

After consent, the phone stores the sharing calendar inside the scoped grant. A single replacement with Off removes the grant, calendar and submission history. Off also resets the active measurement, discards waiting batches and attempts to abort any in-flight request. If phone storage refuses both writing and removal, sharing stays blocked in memory and the settings page warns the user to retry. Persistence cannot be guaranteed through a restart in that case.

The pre-consent workout and any interrupted by withdrawal are ineligible. A successful eligible save is the only source of new reports. There is no usage-only timer. Phase 5F also retries pending work after successful Strava uploads. Keep synthetic device state separate from any later real-data trial and obtain fresh permission before that transition.

Run `npm test` for phone and watch migration, withdrawal and history checks. The [review harness](telemetry-review/README.md) also exercises the generated phone form.

### 5C. Verify the packaged sender

Run `npm run package:check` from `telemetry/` with the prerequisites in the [packaging check](#reproducing-the-packaging-check). This generates disposable keys and routes for each run. Use the output only for offline checks. Do not publish or install this package for real reporting.

The builder prepares the same isolated Dev project as the consent review. Only this copy receives a minified transport and sealed configuration. The phone checks scope 3 before sending, opens the configuration, obtains a challenge, then checks permission again before submitting the signed batch under the `pacelet-v3` domain. The issuer key exists only in the local Worker fixture. The embedded wrapping key and client credentials remain recoverable by someone inspecting the package.

The [engine checks](../telemetry/packaging/engines.mjs) extract the phone JS from both PBWs and drive Pebble callbacks with fictional GPS fixes. They verify the ordinary app, an old preview answer, a refusal, a new Yes and a damaged configuration fragment. The [local bridge](../telemetry/packaging/worker.mjs) hands the Node session's two HTTP requests directly to Miniflare without resolving the synthetic hostname. The 5 km run at 5:00–5:09/km generated 21 inputs and 23 daily bins. Every stored bin matched. The Worker rejected an exact replay and the phone withheld the submission when permission was withdrawn during the challenge.

### 5C.1. Reduce obvious packaging clues

The [builder](../telemetry/packaging/build.mjs) splits the Base64 wrapping key, nonce and encrypted configuration into fragments of at most 12 characters. It shuffles them across four generated sender modules in the temporary Dev copy. Private configuration property names are minified and the Pacelet header names and signing domain travel inside the sealed payload. Ordinary app code and third-party licence notices remain readable. TweetNaCl and the signing protocol are unchanged.

The package check builds twice with the same disposable client credentials. Each copy gets fresh wrapping material and a new layout. Checks cover both archives, the extracted JavaScript, the absence of intact fields and protocol labels, a damaged fragment and both builds signing against the local Worker. The modules can still sit together in the compiled JavaScript. Anyone with the PBW has the reconstruction instructions and can recover the client values. Keep revocation, validation and quotas in place.

### 5D. Test failure handling in the packaged app

Run `npm test` at the root and in `telemetry/`, then run `npm run package:check` inside `telemetry/`. The [failure suite](../telemetry/packaging/resilience.mjs) runs the JavaScript extracted from the Dev PBW in Node, JavaScriptCore and Chromium. Its simulated phone bridge uses fictional tracks, memory storage, manually driven timers and mock HTTP, including Strava. Each engine runs 37 scenarios including manual Strava retry.

| Exercise | Expected result |
| --- | --- |
| Offline, timeout, abort, absent callback, server error or rate limit at either request | Keep the original pending. A new save can trigger one retry after the 60-second cooldown. The 10-second watchdog covers the pair. |
| Invalid challenge, wrong release, 401, 403 or a visible redirect | Stop telemetry for that runtime. The next workout still saves. |
| Empty 204 during challenge | Treat as a failed exchange. Only the signed submission can acknowledge delivery. This case previously skipped the cooldown. |
| Withdrawal or restart while queued, challenging, submitting or waiting | Restart alone sends nothing. Off clears pending work and attempts to cancel active HTTP. Ignore late callbacks. |
| Eight saves with a stalled request | Keep all eight workouts. Only one batch can be in flight and four can wait. |
| Unreadable choice before either request | Stop the exchange without losing the workout. |
| Overlapping Strava upload, duplicate finish, TCX export and telemetry timeout | The exported TCX contains track points, Strava completes once and the track remains intact. |

The local Worker also commits a batch while its acknowledgement is withheld until after the watchdog and cooldown. The phone waits for another trigger. An exact harness replay returns 409. A later workout triggers a fresh challenge for the previous submission and the two workouts count once each. A second Worker with the release disabled returns 401 and leaves all four staging, budget and replay tables empty.

### 5E. Test physical devices

The temporary EU database received one signed batch. The cycling distance and speed bins each incremented once (20 km and 24 km/h). The route and previews were disabled, both temporary resources were deleted and the endpoint returned HTTP 404. The offline simulator was installed afterwards. This confirms delivery during the watch test. It does not establish whether delivery survives immediate app exit.

A second test used a fresh EU database. Polling aggregate counters after each save showed a 5 km run, a 20 km ride, a 3 km walk and another 5 km run in that order. Both runs incremented the 4:40–4:49/km band. The ride counted at 24 km/h and the walk at 10:00–10:09/km. The total stayed at four through a 30-second duplicate check. The offline dashboard showed four saves. Sparse paired cells stayed hidden. The temporary Worker and database were deleted, the endpoint returned 404 and the offline simulator was restored. The subsequent Android check covers immediate exit and loss of connectivity.

From `telemetry/`, run `npm run simulation:check` with Node 24, the SDK and project dependencies installed. This tests the sender with mock HTTP and a reserved .invalid host, then builds and checks `build/phase5e/pacelet-dev-offline.pbw` without a sender. Install with `pebble install /absolute/path/to/pacelet-dev-offline.pbw --phone`. The PBW path comes first because the CLI accepts an optional IP after `--phone`.

The simulator replaces an existing **Pacelet Dev** build. It uses its own phone storage prefix and watch persistence keys. The store app keeps its UUID, history and settings. The simulation disables Pebble Health reads, substitutes a synthetic GPS fix and disables Strava. The watch runs for five seconds before asking to save. On save, the phone replays synthetic points through the tracker on a virtual clock. The normal save, invitation and delivery code then runs. The live progress bar measures simulation time. This does not exercise real sensors, splits or a full-length recording.

| Preset | Duration | Expected counters |
| --- | --- | --- |
| Walk | 30:00 | 3 km and 10:00–10:09/km |
| Run | 23:45 | 5 km and 4:40–4:49/km |
| Ride | 50:00 | 20 km and 24 km/h |

Select a preset, press Select again when ready and wait for **Save test?**. Press Up. On a fresh install, wait for the automatic invitation after Saved and choose Yes for the test. Press Down on the recap and repeat the exercise. Leave the second recap open for ten seconds. Previously saved choices persist across simulator installs. Change them in Pacelet Dev settings.

For a supervised hardware test, use `buildSimulation(config,true)` with fresh disposable client values and a dedicated expiring Worker and EU test database. Confirm logging and previews are disabled before opening the route. Check for a single opted-in batch and matching counters, close the route, delete both resources and verify the endpoint is gone. Turn sharing off afterwards so further saves do not try the retired address. Run shutdown, background and iOS tests separately.

### 5E.2a. Test failures in Emery

Run [the local emulator checks](../telemetry/README.md#emulator-delivery-checks) from `telemetry/`. Use `npm run emulator:check -- --exit-only` for the interrupted challenge alone. The test uses the packaged simulator, pypkjs settings events and a temporary Miniflare database. Each simulated 5 km run must produce a saved summary on the phone.

| Condition | Observed result |
| --- | --- |
| Sharing off, on, off, on | Zero, one, zero and one accepted batches respectively. The two disabled saves made no request. |
| Repeat the first signed submission | HTTP 409. The accepted count stayed at one. |
| Connection failure on the challenge | No submission. A second save during cooldown made no immediate request. Turning sharing off discarded that queued work. |
| Drop the reply after a committed submission | The request timed out. The database contained one additional batch. |
| Rejected credential | HTTP 401. The next workout saved without a request in that runtime. |
| Exit with the challenge reply held back | No signed submission and no retry on relaunch. |

These checks exercise the delivery code with simulated network outcomes. They do not test Android background scheduling, TLS or the phone settings UI. A local workout can survive without a corresponding telemetry count. The original volatile sender lost the interrupted count. Phase 5F adds a bounded retry after a later save.

### 5E.2b. Check delivery on Android

With a physical Pebble and a fresh temporary backend, the operator saved a simulated 5 km run and pressed Back at Saved. The database recorded one run at 4:40–4:49/km. The phone then went offline for a simulated 3 km walk. After reconnecting and reopening the app, a 20 km ride at 24 km/h arrived once. The database contained two saves and no walk. Only aggregate counters were inspected. They cannot establish whether the run finished sending before or after exit.

This verifies one successful immediate exit and recovery on the next connected workout. It does not guarantee delivery under slower network conditions. On-device settings changes and iOS behavior remain untested.

### 5F. Retry interrupted submissions

Only the isolated sharing sender stores retry data. The [phone outbox](../src/pkjs/telemetry_outbox.js) keeps statuses for the ten most recent eligible saves. Each pending entry has a local activity key, creation time and the exact signed-body input, including a random 16-byte submission ID. The activity key and creation time never leave the phone. Each attempt uses a fresh challenge. The ID identifies one submission across attempts and provides no authentication. Web Crypto supplies random bytes when available. Runtimes without it use their JavaScript random generator.

The phone records a pending entry before sending. Acknowledgement drops the body and keeps the submitted status. Expired entries discard their bodies on the next check. Workouts without an eligible save have no entry. There is no history scan. The phone sends the current save first and queues at most one older pending item, oldest first. A successful automatic or manual Strava upload prefers its own pending stats. It can retry another pending item when those are already submitted. Requests already active or queued are skipped. Closing the runtime cancels volatile timers. Startup prunes expired entries without dispatching them. Failed persistence can lose counts. Receipt periods are based on server arrival, so a delayed report can fall in a later period.

The existing batch route accepts schema 4 workout bodies and schema 3 test fixtures. For a fresh test database apply [the batch schema](../telemetry/pilot/batch.sql) alongside the pilot and counter tables. An existing pilot database needs the new receipt table and its expiry index before enabling retries. The Worker verifies the signed body and atomically inserts the SHA-256 digest of the random ID with the counter updates. A duplicate ID with a fresh challenge returns 204 without another increment. Replaying the original accepted challenge still returns 409. The expiry rounds seven days up to the next UTC hour. Use the hourly cleanup schedule in production. The short-lived hardware harness deletes the entire database instead.

The emulator test interrupts the initial challenge, restarts the app and confirms no startup send. Saving again produces two accepted submissions. The packaged sender tests also withhold an acknowledgement after commit and exercise Strava with mocked HTTP. The Android tests in 5E used the previous sender.

### 5F Android retry test

The physical watch test repeated the 5E sequence with a fresh temporary EU database. The operator saved a simulated 5 km run online, saved a 3 km walk offline and closed the app before reconnecting. Reopening alone produced no new count. After the next save, polling showed the 20 km ride first and then the delayed walk. The database recorded three saves and three distinct receipts. Each sport, distance and pace or speed bin matched the expected preset exactly once. The totals stayed unchanged for another 65 seconds. The Worker and database were deleted, the endpoint returned HTTP 404 and the offline Dev simulator was restored.

This checks a retry triggered by a later workout on Android. Strava-triggered retries and lost acknowledgements have only been exercised in local tests.

## 6. Decide whether to release

The [Phase 6 review](telemetry-review/release-readiness.md) recommends keeping collection closed while preparing a limited pilot.

Require a separate decision before enabling production or publishing a build. Start with a limited, expiring pilot. Monitor aggregate volume and failures, review suspicious days before including them, and keep the dashboard private. If a release key leaks, disable its group, close the route if necessary, quarantine affected periods and distribute fresh credentials in a new build. Old builds must continue recording normally. If privacy or integrity is unacceptable, return to local-only counting.
