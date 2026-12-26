# Interim authentication for Pacelet statistics

**Closed cloud pilot.** Both the pilot and production Workers have no public route.
Collection and phone delivery stay off. Tests generate disposable keys.
The pilot has a Worker-level Service Auth policy. Its test token is disabled.
The longer-term request is
[Core Devices #577](https://github.com/coredevices/mobileapp/issues/577).

## Live pilot checks · 2026-12-22

One fictional 5 km run was recorded once. Its replay returned 409.
Missing credentials returned 403. After rotating the test secret without a
grace period, the old secret returned 401 and the replacement returned 200
on the challenge endpoint. Disabling the token then blocked both secrets.
The 401 and 403 responses lacked the pilot Worker response marker.

Both rotation and disabling took time to propagate. At the test location
the previous credential still worked about 0.2 seconds after Cloudflare
confirmed each change. The next probes roughly three seconds after each
change were denied. This is not a global upper bound. During an incident,
close ingestion and disable the token immediately, verify denial and
review any reports received around the change. A replacement credential
requires distributing an updated build to the affected cohort.

## Decision

For a limited pilot, use a revocable Cloudflare Access service token shared
by a release cohort, plus a separate key to authenticate each report. This
keeps a single decision on the watch. No account, email, CAPTCHA, phone
settings screen, public registration service or installation ID is needed.
The phone must do nothing until a new external-reporting opt-in. A local
preview acceptance never qualifies. Declining or withdrawing clears pending
work and leaves recording, saving and Strava independent of the service.

This deters submissions made from the public source alone. It limits replay
and allows rapid revocation. **Anyone with the distributed PBW can potentially
recover both credentials.** They can then fabricate fresh reports. The two
checks share one trust boundary. The design cannot establish installation
counts, one vote per person, genuine exercise or resistance to a determined
attacker. If those guarantees are essential, keep collection closed.

## First check · Cloudflare Access

1. Use a separate pilot Worker and empty test D1 database. Keep production
   private. Configure [Worker-level Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
   covering all hostnames, including workers.dev and previews. Keep alternate
   URLs disabled. Verify policy coverage before enabling a test route.
2. Use Service Auth only. Require the specific [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
   dedicated to this cohort. No bypass, browser login or wildcard approvals.
   The token must grant access only to this ingest service. No dashboard,
   Wrangler, database, DNS or Cloudflare management permissions.
3. Provide the two Access headers on each HTTPS request to the fixed host.
   Access checks them before Worker execution. Missing or invalid credentials
   should be denied without an invocation. Verify this against [Worker metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)
   before trusting it. A leaked Access token alone can still consume quota,
   even if the Worker rejects every report.
4. Keep credentials out of Git, test fixtures, source maps, logs, config pages
   and ordinary source builds. Inject only into an isolated opt-in pilot build.
   Use separate credentials for development and each pilot cohort. Default
   builds omit the sender credentials and fail closed. Packaging or encrypting
   a shared secret cannot make it confidential on someone else's device.

## Second check · authenticate one report

The [pilot transport](../telemetry/pilot/phone.cjs) uses the SHA-256 build
of [jsSHA](https://github.com/Caligatio/jsSHA). The [pilot Worker](../telemetry/pilot/worker.js)
uses [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/).
A random 32-byte HMAC key is shared per pilot cohort. A separate 32-byte
issuer key stays at the Worker. Never distribute the issuer key. The Worker
requires its configured Access audience on both requests and refuses
requests when disabled, expired or missing the required keys.

1. After consent, POST an empty body to `/v2/challenge`. The Worker supplies
   a challenge containing the cohort, server UTC minute and a fresh 128-bit
   random nonce, authenticated by the issuer. No database write is needed.
   This removes the need for secure phone randomness and clock synchronisation.
2. Recheck consent. POST the unchanged schema-2 JSON to `/v2/report`.
   The phone sends the challenge and a separate HMAC-SHA-256 tag. The input
   is `pacelet-v2`, the fixed hostname, `POST`, the path, the complete
   challenge and the exact body bytes, separated by single LF bytes.
   Local tests use a reserved hostname. The separate edge check permits only the dedicated pilot hostname.
3. Reject future challenges and those outside the issuing minute and next
   two minutes. Check both tags, size, schema, method and destination. Reserve
   the nonce digest, increment the daily budget and stage the report in
   [one D1 transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/).
   Concurrent replays cannot commit twice. A spent digest and expiry minute
   have no foreign key to a report. The five-minute maintenance schedule
   removes expired digests and previous budget days. The UTC minute still
   exposes timing metadata. No replay record is included in the dashboard.
4. Discard uncertain writes, including throttled reports. Back off for one
   minute. Suspend delivery for the session on 401, 403 or visible redirects.
   Abort outstanding work on withdrawal. No fallback to unsigned requests.

## Local evidence and limits

From `telemetry/` on Node 24 run `npm ci`, `npm test` and
`npm run pilot:check`. The latter starts a temporary local Worker and D1
database and uses [Wrangler's simulated Access audience](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).
It checks the actual signing code in Node and, when installed, the macOS
JavaScriptCore shell and headless Chromium. Override `JSC_PATH` or
`CHROME_PATH` to change those executables. Check the printed engine list.
The HTTP bridge and Access token checks are simulated. No proof of actual
device compatibility, edge denial, credential revocation or billing is implied.

A synthetic first 5 km run without additional feature events generated
18 reports and 36 HTTP calls. Each accepted report changes one spent
digest, one budget row, one review row and 1–16 bins. These are logical
writes before cleanup, indexes and rollups. The pilot permits at most 1,000
accepted reports per UTC day. That is 2,000 HTTP calls for 1,000 successful
pairs, plus any failed or unused challenges. This pilot limit cannot cap
Worker invocations or all [D1 usage](https://developers.cloudflare.com/d1/platform/pricing/).
A leaked Access credential could exhaust the [account allowance](https://developers.cloudflare.com/workers/platform/limits/).
The short queue timer also risks losing reports when the phone runtime exits.

The [Pebble XHR bridge](https://github.com/coredevices/mobileapp/blob/7c25578be0d76a973e449037b4511ea49d6cf4f6/libpebble3/src/commonMain/kotlin/io/rebble/libpebblecommon/js/XMLHTTPRequestManager.kt)
supports setting headers and limits redirect following to GET/HEAD in the shared
request helper. Confirm the actual app version, engine, header forwarding,
timeouts and redirect behaviour with synthetic test credentials on each
platform. A response status alone cannot establish whether an underlying
client already followed a redirect.

## Cloud pilot checkpoint

The separate `wrangler.edge.jsonc` targets `pacelet-auth-pilot` and EU D1
`pacelet-auth-pilot-eu`. It has no local Access simulation, HTTP targets,
scheduled jobs or signing keys in configuration. Keep the checked-in settings
disabled. The cloud database uses the two normal migrations plus
`pilot/schema.sql`. The production dashboard never reads it.

Before a live check, confirm Zero Trust onboarding, a Worker-level policy for
all traffic, Service Auth restricted to a dedicated temporary token, no other
allow or bypass policies and the expected audience. Never give the test
client an account API key. Use a time-limited test configuration with fresh
issuer and report keys, independent of production. The client needs the
report key only. No access or signing credentials belong in chat or Git.

The operator check `node pilot/edge-check.mjs` reads PILOT_ACCESS_ID,
PILOT_ACCESS_SECRET and REPORT_KEY from the process environment. It sends
one unauthenticated POST and stops unless denied with 403 and no Worker
marker. Then it expects 200 for a challenge, 204 for one fictional 5 km
report and 409 for an exact replay. Redirects are never followed. Confirm
a single added report via private D1 reads. Check actual invocation metrics
separately. A missing marker by itself does not prove quota accounting.

Return to the disabled configuration immediately after testing, even on
failure. Verify no public targets, revoke temporary credentials and clear
pilot replay state after the acceptance window. There is no scheduled
expiry cleanup while the cloud pilot is parked.

## Privacy review · 2026-12-22

**Keep external delivery off.** The current local preview sends no reports.
The pilot used fictional exercise data over a real network connection.
No raw authentication records or identifying values are included here.

Between 20:34 and 20:41 UTC the pilot's Access authentication API returned
23 events (9 allowed and 14 denied). All had a source IP, country code,
timestamp, request path and Cloudflare request ID. The two report attempts
were distinguishable from the 21 challenges. No user ID was populated,
the email field contained no email address and the response had no request
body. An Access decision does not tell us whether D1 accepted a report.
The shared token does not hide the sender's network address. At low volume
someone with access to both datasets could associate a report attempt with
a change in a daily exercise count.

The Workers configurations disable observability, and the deployed scripts
had Logpush off and no tail consumers. The ingest code does not store IPs,
countries or request IDs in D1. Access records are separate. Cloudflare's
[service authentication filter](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/access-authentication-logs/)
only changes visibility. [Gateway PII controls](https://developers.cloudflare.com/cloudflare-one/roles-permissions/)
do not cover Access authentication logs. No supported Access setting to
prevent storage of those fields was identified.

Cloudflare lists [24 hours for Free Access logs](https://developers.cloudflare.com/cloudflare-one/insights/logs/).
In the same test window the separate GraphQL dataset
`accessLoginRequestsAdaptiveGroups` returned five groups with IP, country,
service token ID and request ID. The two APIs need not return equal counts.
This account's [query limit](https://developers.cloudflare.com/analytics/graphql-api/features/discovery/settings/)
was 7,776,000 seconds (90 days) for that dataset. This is a lookback limit,
not a deletion guarantee or proof that each record survives for 90 days.

After 2026-12-23 20:41 UTC, repeat both read-only checks for the original
window without reopening the Worker. Count records with populated IPs in
memory only. Even an empty result cannot establish deletion from internal
systems. Confirm retention with Cloudflare before making a deletion promise.

If account-visible IP or country is unacceptable, do not ship this direct
Access design. A separate relay would need its own logging and abuse review.
If temporary network logging is acceptable, disclose who can see it and why,
separate it from exercise counters, avoid exports, limit admin access and
ask again before any upload. Do not describe the complete service as anonymous.

## Privacy, cost and release gates

- [Access authentication logs](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/access-authentication-logs/)
  can contain service identity and network metadata. Hiding them in the UI
  does not establish deletion. Review actual fields, access and retention
  with fictional traffic. A cohort label, receipt timing, daily staging and
  small counts can also link reports. The EU D1 restriction only covers D1.
  If provider logging is incompatible with the privacy commitment, stop.
  Update the public and offline disclosures before fresh consent.
- Verify account plan and token limits, the unauthorised traffic path,
  missing/invalid signatures, clock skew, revoked builds, concurrent replays,
  offline conditions, opt-out during delivery and quota consumption. Verify
  that supported Android and iOS PebbleKit JS runtimes can sign and send
  before shutdown. Implement delayed reporting and sparse-bin safeguards.
- Keep the shared burst limiter. Reassess the daily report limit before a live pilot. Quarantine is a quality control and does
  not limit billing. Monitor invocations, D1 reads/writes and daily review
  status. Exercise shutdown on a test Worker. Never put an automated
  credential-issuing endpoint in front of Access.
- Start with a short pilot and expiry, for example 30 days. For a suspected
  leak revoke the cohort token in Access, disable routes, suspend ingestion,
  quarantine affected receipt days and rotate both keys in a new build.
  Old builds silently lose telemetry. If compromise is frequent, stop the
  pilot. No privileged key should ever be distributed to clients.
