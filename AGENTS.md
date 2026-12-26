# AGENTS.md

This file gives AI coding agents the local context needed to work on Pacelet
without rediscovering the project shape every time.

## Project Overview

Pacelet is a Pebble watchapp for recording outdoor activities.
The watch app is the activity controller and live dashboard; the paired phone is
the GPS recorder.

The only target platform is `emery`. It is the device the owner has and its
native 200x228 display should guide visual layout, emulator screenshots, and
manual QA.

Core behavior:

- The user can choose Walking, Running, or Cycling before starting.
- The watch uses a guided start flow: choose activity from a compact menu, wait
  for phone GPS lock, show a 3-second countdown, then start recording.
- Walking shows elapsed time, distance, steps, and heart rate.
- Running shows elapsed time, distance, smoothed pace, and heart rate.
- Cycling shows elapsed time, distance, smoothed speed in km/h, and heart rate.
- The top status bar shows the current time on every watch screen.
- Each completed kilometre displays a six-second watch-side split summary with
  kilometre time, split pace or average cycling speed, and current HR.
- Heart rate comes from Pebble Health on the watch.
- GPS points, activity summaries, and heart-rate samples are kept by phone-side
  Pebble JavaScript.
- Personal Strava upload is implemented with credentials entered in the Pebble
  configuration page. This is intentionally personal-use only.
- Recent saved activities are surfaced in the configuration page for TCX export
  and Strava retry.
- Paceboard uses one fixed Sand & Slate palette. The configuration page
  controls Full / Key moments / Off motion and HR thresholds. The former
  DARK_MODE protocol slot remains for compatibility but does not affect drawing.

## Important Files

- `package.json`: Pebble manifest, message keys, supported platforms, and npm
  scripts.
- `CHANGELOG.md`: User- and maintainer-facing history for every released
  version.
- `wscript`: Pebble SDK build configuration.
- `src/c/main.c`: Watch entry point, Pebble subscriptions, and window lifecycle.
- `src/c/pacelet.h`: Shared watch model and synchronized activity/GPS enums.
- `src/c/pacelet_model.c`: Model initialization and shared state helpers.
- `src/c/activity_controller.c`: Activity transitions, button actions, timers,
  kilometre splits, and watch-side HR sampling.
- `src/c/watch_services.c`: AppMessage transport and persisted watch settings.
- `src/c/watch_ui.c`: Emery screen rendering, themes, fonts, and bitmap assets.
- `docs/watch-architecture.md`: Watch-side module boundaries and change guide.
- `src/pkjs/index.js`: Phone-side PebbleKit JS entry point and event
  coordination.
- `src/pkjs/activity_store.js`: Settings and saved-activity localStorage
  persistence.
- `src/pkjs/gps_service.js`: Geolocation watch/polling and live watch updates.
- `src/pkjs/gps_diagnostics.js`: Bounded GPS decision counters and event history.
- `src/pkjs/tcx.js`: Shared TCX generator used for Strava uploads and phone exports.
- `src/pkjs/strava_service.js`: Strava token exchange, upload, and polling
  orchestration.
- `src/pkjs/tracker_core.js`: Pure tracking logic used by the phone app and
  deterministic tests.
- `src/pkjs/strava.js`: Strava settings normalization, token refresh request
  generation, TCX generation, multipart upload request generation, and upload
  status helpers.
- `src/pkjs/config_page.js`: Embedded settings page opened by Pebble's
  configuration flow.
- `docs/phone-architecture.md`: Phone-side module boundaries and change guide.
- `resources/images/`: Generated black/white Material Symbols icon PNG
  resources used by the watch UI.
- `store-assets/`: Pixel-native Pacelet app-store icon assets and SVG master.
- `test/tracker_core.test.js`: Node test harness for GPS lock gating,
  pace/speed smoothing, pause/resume behavior, HR samples, and finish summaries.
- `test/strava.test.js`: Node test harness for Strava settings, TCX generation,
  multipart upload body generation, and config page generation.
- `test/runtime_services.test.js`: Node test harness for localStorage, GPS
  lifecycle, and Strava network orchestration.
- `tools/generate_activity_icons.js`: Dependency-free generator for the
  walking/running/cycling menu icon PNG resources.
- `tools/generate_brand_assets.js`: Dependency-free generator for the 25px app
  menu icon and app-store logo assets.
- `tools/manual_emery_gps.py`: Manual `emery` emulator harness with delayed
  simulated phone GPS around a jittered 1 km loop.
- `tools/screenshot_emulator.py`: Real emulator screenshot harness. Defaults to
  `emery` and can drive the app to choose/GPS/countdown/activity/paused screens.
- `tools/pypkjs_gps_sim/sitecustomize.py`: Local `pypkjs` geolocation shim
  loaded only by the emulator harnesses via `PYTHONPATH`.
- `tools/render_watch.py` and `tools/watch_preview.c`: Native fixtures for the
  shipping UI, motion lifecycle checks and screenshot generation.
- `tools/render_screenshots.js`: Historical software mock renderer.

## Architecture Notes

Keep watch-side and phone-side responsibilities separate:

- Watch C should own UI state, button interactions, elapsed-time display, and
  heart-rate reads. The current watch state flow is `Choose -> GPS/Ready ->
  Countdown -> Active/Paused/Finished`.
- Keep shared watch state in the single `PaceletModel` declared in
  `src/c/pacelet.h`; avoid adding unrelated module-level state.
- Keep lifecycle wiring in `main.c`, state transitions in
  `activity_controller.c`, transport/persistence in `watch_services.c`, and
  drawing in `watch_ui.c`.
- Watch screens use a right-side action rail with small icons aligned to the
  hardware `UP`, `SELECT`, and `DOWN` buttons instead of footer button text.
  The rail uses slate with pale action icons in the fixed Paceboard palette.
- Phone JS should own GPS acquisition, GPS point filtering, distance math,
  smoothed speed/pace calculations, persistence, and sync integrations.
- Pure logic that can be tested without Pebble runtime should live in
  `src/pkjs/tracker_core.js`.
- Keep Pebble event wiring and cross-service coordination in
  `src/pkjs/index.js`; persistence belongs in `activity_store.js`, geolocation
  lifecycle in `gps_service.js`, and Strava network workflows in
  `strava_service.js`.

AppMessage payloads are declared in `package.json` under `pebble.messageKeys`.
Any new watch-phone message must be added there before use in C or JS.

Current settings message flow:

- Phone sends `MOTION_MODE` and HR thresholds on ready, settings save, and
  `REQUEST_SETTINGS`; the watch persists them in version 3 settings.
- Old version 2 thresholds migrate; the old `DARK_MODE` slot is retained/ignored.
  Do not renumber message keys or clear activity history for appearance changes.

## Activity Type Mapping

The numeric activity type sent from the watch to the phone is:

- `0`: Walking
- `1`: Running
- `2`: Cycling

Keep this mapping synchronized between `src/c/pacelet.h` and
`src/pkjs/tracker_core.js`.

## GPS And Metrics

Current defaults:

- Start lock accuracy: 25 m or better.
- Track point accuracy: 60 m or better.
- Minimum accepted point interval: 5 seconds.
- Minimum accepted point distance: 5 m.
- Live speed/pace smoothing: recent 10-second window plus an exponential moving
  average, with faster deceleration and a low-speed stop clamp.
- Reject fixes older than 15 seconds and require fresh lock before starting.
- The current phone GPS bridge omits `position.timestamp`. Use callback receipt
  time only when it is missing; keep supplied timestamp validation intact.
  Include this phone callback shape in start-flow tests and emulator QA.
- After a 20-second accepted-point gap or persistent implausible movement,
  confirm a new GPS segment with at least three coherent fixes spanning four
  seconds (five over eight seconds when accuracy is worse than 35 m).
- Suppress position jitter within a bounded accuracy-based deadband; smooth
  uncertain positions over up to three seconds. Live speed uses net displacement
  over the recent window to reduce zigzag inflation.
- Preserve segment boundaries, cumulative distance, accuracy, and original
  coordinates of smoothed points in storage and both TCX export paths.

Running displays `CURRENT_PACE` as seconds per km. Walking intentionally shows
Pebble Health steps in the live movement row; its kilometre split still shows
split pace. Cycling displays `CURRENT_SPEED` as centi-metres per second,
formatted as km/h.

## Strava Notes

The current Strava implementation is a personal/direct flow:

- The Pebble configuration page stores client ID, client secret, refresh token,
  optional one-time authorization code, access token, expiry, and auto-upload
  preference in phone-side localStorage.
- If an authorization code is present when settings are saved, PebbleKit JS
  exchanges it for access/refresh tokens and clears the code.
- Authorization codes are short-lived and single-use. They are tied to the
  Strava API client, not a watch instance. A reinstall that loses the locally
  stored refresh token needs a fresh authorization code.
- Strava uploads require `activity:write`. The config page has an authorization
  helper URL requesting `read,activity:write`; the runtime records the granted
  scope from token responses and skips upload with a clear error when it knows
  `activity:write` is missing.
- PebbleKit JS refreshes the Strava access token with `client_secret`.
- PebbleKit JS generates TCX from saved GPS/HR samples.
- PebbleKit JS uploads TCX to Strava using multipart/form-data.
- PebbleKit JS polls Strava briefly for the resulting activity ID.
- The same configuration page lists recent saved activity summaries and can send
  `export_tcx` or `retry_strava` actions back to phone-side JS.

This is a personal, user-supplied credential flow rather than a managed OAuth
service. Public builds must clearly state that each user needs their own Strava
API client and that the client secret and tokens are stored in Pebble app
settings on the phone.

## Commands

Run deterministic tests and JS syntax checks:

```sh
npm test
```

Regenerate UI and brand icon PNG resources:

```sh
npm run icons
```

Regenerate design SVG screenshots:

```sh
npm run screenshots
```

Generate PNG previews for visual inspection:

```sh
npm run screenshots:png
```

Capture a real emulator screenshot of the app:

```sh
npm run screenshots:emulator
```

Capture the main emulator app flow in one command:

```sh
npm run screenshots:emulator:all
```

Fast screenshot rendering uses `tools/render_watch.py` and the sibling
`../pebble-watchface-agent-skill/watchface-lab/renderer` compiled PebbleOS graphics
objects. Run `pebble build` first. It compiles the shipping renderer in a temporary
project and writes native 200×228 images at 2×, SVG wrappers, motion GIFs and an
overview. It also checks motion cancellation/modes and exact final frames.

`npm run screenshots:emulator` uses `tools/screenshot_emulator.py`. It builds
and installs the PBW in the `emery` emulator, saves PNGs under
`screenshots/emulator/`, and kills/restarts existing emulators unless
`--reuse-emulator` is passed. Use `npm run screenshots:emulator:all` after UI
changes to capture choose, GPS searching, GPS ready, countdown, activity,
kilometre split, paused/finish, live pages (including route), history and
recovery. All-screens mode drives one emulator session by default. Pass
`--isolated` to start from a fresh install for each capture.

Run the manual `emery` emulator GPS harness:

```sh
npm run manual:emery:gps
```

Build the Pebble bundle:

```sh
pebble build
```

The built PBW is written to `build/pebble-activity-tracker.pbw`.

## Phone Development Installs

Use a separate app identity for real-phone/watch testing so sideloads cannot
replace the store-installed Pacelet or interfere with its updates and history.
Changing the display name alone is insufficient; the UUID must also differ.

| Build | `pebble.displayName` | `pebble.uuid` |
| --- | --- | --- |
| Production / Pebble Store | `Pacelet` | `4481EF3F-FB7F-4EE1-85C4-5B3E1DBA08B2` |
| Local development | `Pacelet Dev` | `6038A669-EDA3-429E-BF33-0398BCCC0659` |

- Reuse the fixed development UUID across test builds so development history
  and settings survive ordinary updates. Do not generate a new UUID per build.
- Build the development variant in an isolated source copy with its own build
  directory, containing the changes being tested. Override the two manifest
  fields above in that copy and rebuild with `pebble build`; the UUID is also
  compiled into the watch binary, so editing only an existing PBW's manifest is
  insufficient. Keep the main checkout's manifest and release bundle production.
- Give the resulting bundle a clear name such as `pacelet-dev.pbw`. Check its
  `appinfo.json` UUID and display name before running
  `pebble install --phone --logs /absolute/path/to/pacelet-dev.pbw`.
- Do not sideload the production UUID for testing unless the user explicitly
  requests replacing their production installation. Publish store releases from
  the production build only; never publish the development UUID.
- Development has separate phone localStorage and watch persistence. Expect
  its own activity history, recovery state, settings, and Strava credentials;
  do not copy production storage or credentials into it automatically. Keep
  Strava auto-upload off for routine test activities.
- Changing future test builds does not repair an existing production sideload
  or restore lost history. Do not uninstall or reset production to switch this
  workflow; preserve existing activities before any requested repair.

Pebble documents the UUID and display name in
[App Metadata](https://developer.repebble.com/guides/tools-and-resources/app-metadata/).
The phone runtime passes `appInfo.uuid` to localStorage on both
[Android](https://github.com/coredevices/mobileapp/blob/master/libpebble3/src/androidMain/kotlin/io/rebble/libpebblecommon/js/WebViewJsRunner.kt)
and [iOS](https://github.com/coredevices/mobileapp/blob/master/libpebble3/src/iosMain/kotlin/io/rebble/libpebblecommon/js/JavascriptCoreJsRunner.kt).

## Parallel sessions and worktrees

- Prefer one Git worktree and one branch per concurrent session. Use the
  session's native worktree option when available. Otherwise inspect
  `git worktree list` and `git status --short --branch`, then create a sibling
  checkout from the agreed base, for example
  `git worktree add -b codex/my-task ../pacelet-my-task origin/main`
  after fetching. A new worktree starts from a commit. Uncommitted edits in
  another checkout stay there.
- Keep builds, installed dependencies, test output and temporary files in
  that session's worktree or its own temporary directory. Use fixture
  configurations for tests. Keep private deployment files in the release
  checkout. Coordinate access to the shared emulator, phone, Cloudflare
  deployment and store with other sessions.
- Commit only the session's changes. Give the integration session the branch
  and commit ID to merge or cherry-pick. Coordinate version and changelog
  edits before release. Never stash, restore or discard another session's
  edits. Remove only your own clean worktree after integration.

## Commit, push and publish

- Treat an authorised store release as including publication of the matching
  public source on GitHub. A request to commit or push alone does not authorise
  a store release or production deployment.
- Integrate the intended changes, update the version and dated changelog,
  and prepare release notes. Run `npm test` and the relevant build and
  telemetry tests. Review the staged file list, diff and
  `git diff --cached --check`. In the private release checkout run
  `npm run public:check` from `telemetry/` against the working tree and index.
  Exclude production hostnames, credentials, private configs, PBWs and
  downloaded data from Git and GitHub assets.
- Commit with a Conventional Commit message. Build the store package from
  the clean release commit using the private store packaging workflow.
  Check the production UUID, version, Emery target, privacy notice and
  archive checksum. Keep the checksum and commit ID together privately.
- Push the release commit to the agreed branch and an annotated
  `v<version>` tag pointing at that exact commit. Verify both remote refs
  before publishing the verified PBW. Never force-push or move an existing
  release tag. If a step fails, report which steps succeeded and resume
  from the verified state to avoid duplicate uploads.
- Verify the public store version and matching GitHub tag after publication.
  Keep later service-only changes separate from the tagged app snapshot.
  Record any difference between the deployed service and the notice embedded
  in the released app for the next store update.

## Development Guidance

- Use Conventional Commits for all future commits, for example
  `feat(gps): improve recovery after signal loss` or
  `fix(tcx): preserve recorded segment distances`.
- Before committing a completed change set, bump the version in `package.json`
  and add a dated entry to `CHANGELOG.md`. Use Semantic Versioning: patch for
  fixes, refactors, tests, documentation, and other compatible improvements;
  minor for backward-compatible features; major for incompatible changes.
- Keep an `Unreleased` section at the top of `CHANGELOG.md`. When a change set
  is completed, move its entries under the new version and current date. Do not
  bump the version for ignored emulator captures or other uncommitted local
  artifacts.
- Prefer small, focused changes. Pebble apps are constrained and AppMessage
  payload size matters.
- Keep C memory usage conservative; avoid large buffers or dynamic allocation
  unless clearly justified.
- Keep phone-side logic compatible with PebbleKit JS. Avoid modern JavaScript
  syntax unless the Pebble bundler/runtime is known to support it.
- Add or update tests in `test/tracker_core.test.js` for changes to GPS math,
  pace/speed smoothing, pause/resume semantics, activity type behavior, or
  summary generation.
- Add or update tests in `test/strava.test.js` for changes to TCX output,
  Strava token request generation, upload form fields, or config page behavior.
- Regenerate screenshots when the watch screen layout or labels change.
- Commit regenerated mock screenshots in `screenshots/` when they document an
  intentional UI change. Do not commit real emulator captures from
  `screenshots/emulator/`.
- Always close the emulator when finished, including after failed or interrupted
  runs. Use `pebble kill --force` and verify that the Pebble emulator and pypkjs
  have stopped before handing back to the user. This includes manual GPS runs.
  Leave it open only if the user explicitly requests a live session.
- The manual emulator GPS harness deliberately kills existing emulators by
  default so the `pypkjs` shim is loaded. Use `--reuse-emulator` only when you
  know the existing phone runtime already has the shim.
- Do not commit generated build internals unless explicitly requested. The PBW
  can be rebuilt with `pebble build`.

## Routine releases

When Liam asks to push and publish a Pacelet version, that request includes
the matching Cloudflare app-version allowlist deployment. Use the release
script with Node 24. No separate Cloudflare confirmation is needed for
that version-only update during an existing live store window.

- Prepare the Unreleased changelog and `store-assets/release-notes-X.Y.Z.txt`,
  then run `npm run release -- --prepare X.Y.Z` once. Review the version,
  generated fixtures and other changes, run the tests and commit the intended
  files using Conventional Commits. Keep unrelated changes separate.
- From clean main, run `npm run release -- --publish X.Y.Z`. This includes
  preflight, the Worker update, Git push, Pebble Store publication and tag.
  Use `--check` instead of `--publish` for preflight only.
- Keep the production UUID, current consent choices, credentials, expiry,
  schedules and routes. Stop for separate approval for a new collection
  window, changes to data collection, credentials or any unrelated deployment.
  Never publish PBWs to GitHub. See README for partial release recovery.
