# Pacelet privacy policy

Updated 22 December 2026 · Local preview

**Usage statistics are off by default. Even if you turn them on, they stay on your phone.** Neither the developer nor Cloudflare receives usage reports. Pacelet does not require a Pacelet account.

## Your choice

After you save an activity, the watch may ask whether to count exercise and app use. Choose More to learn about it, Yes to start counting or No to decline. You can record, export and use Strava either way.

To change your mind, open Pacelet settings in the Pebble phone app, find Privacy & usage statistics, choose Off or On and tap Save Settings. Off stops counting and clears the usage counters. Your preference is remembered on the phone and watch. Your saved workouts, exports and Strava uploads are unaffected.

## What usage statistics exclude

**No heart rate. No location data.** Statistics exclude health readings, steps, heart-rate zones, GPS coordinates, routes, altitude, GPS accuracy and individual splits. They also exclude names, user and device IDs, Strava credentials, exact workout timestamps and workout files.

## What counts when you opt in

The preview tests ways to understand how people exercise, which features they use and where recording fails. It starts with new activity and never scans your history. Only workouts started and saved while counting is on contribute exercise measurements.

**Exercise.** Pacelet counts walks, runs and rides by rounded distance, moving and elapsed time, pauses and time paused. Distance rounds to the nearest 250 m below 1 km, the nearest kilometre from 1 to under 20 km and wider steps for longer activities. It groups walking and running pace into 10-second bands and rounds cycling speed to whole km/h within the usual ranges. For example, a 5.2 km run at 4:45/km adds one to the 5 km count and one to the 4:40–4:49/km count. The two counts have no shared workout ID.

**Habits.** Pacelet counts active days, weeks and months, weekdays, gaps between workouts, streaks, milestones, sports used and weekly distance and moving time. These figures describe activity on this installation. Reinstalling can reset them.

**App use.** Pacelet counts visits to history, activity details, the button guide, splits and route screens, plus time bands for the last two. It counts app version, Android or iOS when available, motion preference and whether Strava is enabled, configured or set to upload automatically.

**Reliability.** Pacelet counts GPS search outcomes, time to get a fix, interruptions, recoveries, reconnections, saves, recovery actions, TCX preparation and Strava upload results. Counting a GPS interruption reveals no coordinates.

## Where the counters live

The watch passes usage signals to the paired phone. The separate exercise and app use counts disappear when the phone app’s JavaScript session ends. To calculate habits across sessions, the phone keeps the first active month, most recent active day, week and month in UTC, streaks, milestones and running totals until you switch statistics off or the app data is cleared. Weekly totals use minutes and tenths of a kilometre per sport before further rounding.

A count of one can still reveal a measurement. This preview gives no permission to upload statistics. Before any external reporting, Pacelet will explain the change and ask again. Preview counts will stay local.

## Recording a workout

The phone uses GPS to record your route and calculate distance, pace and speed. The watch reads heart rate and steps from Pebble Health when available. The watch and phone keep settings and recovery information for interrupted activities. The phone stores up to 10 recent activities, including times, GPS points, diagnostics, heart-rate samples and summaries. New saves replace the oldest entries. If space runs low, Pacelet can remove detailed samples from activities already uploaded to Strava sooner.

## Exports and Strava

TCX files can include precise routes, timestamps and heart rate. Anyone you share a file with can read those details. Keep exported copies and diagnostic logs private.

Strava is optional. You supply your own Strava API client. Pacelet stores its client ID, client secret and tokens in the app’s local storage on your phone until you replace or clear them or clear the app data. When you connect or upload, Pacelet communicates directly with Strava. Manual retries and automatic uploads can send the full TCX activity to Strava. Manage uploaded copies in Strava and exported files wherever you saved them.

## Questions

For privacy questions, data protection requests or complaints, open Pacelet’s listing in the Pebble App Store and select **Contact Developer** to reach Liam Cordelle.

For general questions, suggestions and bug reports, use GitHub Issues at github.com/LiamCordelle/pacelet/issues. **GitHub Issues are public.** Never post personal details, workouts, health information, locations, credentials or logs there.

---

[Detailed statistics and rounding rules](docs/telemetry-architecture.md) · [Example counts from fictional workouts](docs/telemetry-examples.json) · [Project issues](https://github.com/LiamCordelle/pacelet/issues)
