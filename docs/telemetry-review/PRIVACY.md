# Pacelet privacy policy

Notice updated 1 January 2027 · Applies to Pacelet 0.14.0 and later.

**Sharing is off by default.** I’m Liam Cordelle, the developer and data controller for Pacelet’s optional statistics. I use them to improve Pacelet by understanding which workouts and features people use and where recording or uploads fail. I rely on your consent to store and send these statistics. I don’t use them to assess your health, identify you or target advertising.

## Your choice

If you haven’t chosen yet, Pacelet asks once after you save a workout on your watch. Select More for details. Yes shares statistics from future activities only. The workout you just saved and earlier workouts stay private unless you separately choose to include recent activities on your phone. No or Back on the question keeps sharing off.

In the Pebble phone app, open Pacelet settings and find **Privacy & usage statistics**. To start sharing, choose an On option and tap Save Settings. You can record workouts, export files and use Strava either way. Existing choices cover future activities only. Earlier preview counts stay private.

**Including recent activities.** Choose On including recent activities to also send statistics once from up to 10 workouts already saved on this phone. Saving settings starts sending immediately via Cloudflare, one workout at a time. Only sport, rounded distance, moving time and pace or speed bands are included. These counts are separate from new workouts and do not affect streaks. Pacelet skips workouts already in its delivery records. After switching off, only a yes/no flag about the import remains to prevent repeating it. Clearing app data resets that flag.

To withdraw consent, choose Off and tap Save Settings. This stops sharing and clears local statistics and pending retries. Your workouts stay on your phone. Anything already sent may still arrive. Withdrawal does not affect earlier processing based on consent. I cannot reliably separate your contribution from pooled counts.

## What usage statistics exclude

**No heart rate. No location data.** Statistics exclude health readings, steps, heart-rate zones, GPS coordinates, routes, altitude, GPS accuracy and individual splits. They also exclude names, user and device IDs, Strava credentials, exact workout timestamps and workout files.

## What Pacelet sends and when

When you start and save a workout with sharing on, Pacelet first requests a short-lived security code from Cloudflare, then sends the workout and app statistics together. Opening the app alone sends no statistics. If delivery is interrupted, a later save or successful Strava upload can retry one earlier set of statistics. The details below can travel together. An unusual combination or the timing of a submission could make an activity recognisable.

**Exercise.** Pacelet counts walks, runs and rides by rounded distance, moving and elapsed time, pauses and time paused. Distance rounds to the nearest 250 m below 1 km, the nearest kilometre from 1 to under 20 km and wider steps for longer activities. It groups walking and running pace into 10-second bands and rounds cycling speed to whole km/h within the usual ranges. For example, a 5.2 km run at 4:45/km adds one to the 5 km count and one to the 4:40–4:49/km count. Pacelet also counts how often that distance and pace occur together and which sports people do on each weekday (UTC).

**Habits.** Pacelet counts active days, weeks and months, weekdays, gaps between workouts, streaks, milestones, sports used and weekly distance and moving time. These figures describe activity on this installation. Reinstalling can reset them.

**App use.** Pacelet counts visits to history, activity details, the button guide, splits and route screens, plus time bands for the last two. It counts app version, Android or iOS when available, motion preference and whether Strava is enabled, configured or set to upload automatically.

**Reliability.** Pacelet counts GPS search outcomes, time to get a fix, interruptions, recoveries, reconnections, saves, recovery actions, TCX preparation and Strava upload results. If recording is interrupted, Pacelet uses a local workout reference to check that sharing was on at the start and stayed on. It counts recovery decisions once per interruption, including automatic and manual resumes, saving directly and discarding. Up to 16 decisions stay on the phone until the next eligible save or until you switch sharing off. Discarding sends nothing on its own and contributes no workout measurements. Counting a GPS interruption reveals no coordinates.

## Where the data goes

**Local diagnostics.** While sharing is enabled, phone settings show recent delivery statuses. You can also enable a separate log of up to 128 events covering recording, recovery, saves, Strava and statistics delivery. Logging is off by default. The log stays on the phone unless you copy and share it. It contains no timestamps, workout details, addresses or credentials. Switching logging or sharing off clears it.

**On your phone.** Pacelet remembers your choice locally until you change it or clear the app’s data. To count habits across sessions, Pacelet keeps the first active month, most recent active day, week and month in UTC, streaks, milestones and running totals until you switch statistics off or clear the app data. Weekly totals use minutes and tenths of a kilometre per sport before further rounding. For up to ten recent eligible activities, Pacelet keeps a local workout reference and delivery status. Pending entries also include the time they were queued, the statistics and a random code. The phone uses these for retries for up to seven days. The local reference and queue time stay on the phone. The code is different for each workout. It does not identify your phone or account. Pacelet removes the pending statistics when delivery is confirmed or when it next runs after expiry. Turning sharing off clears pending statistics and delivery statuses immediately.

**Cloudflare.** Cloudflare processes the statistics on my behalf. It also sees your IP address and network details when your phone connects. An IP address can suggest your approximate location. I disable Worker request logging and tracing. Cloudflare may keep network data for its own operations, security and legal obligations. Its retention periods can differ from mine. See www.cloudflare.com/privacypolicy/.

**International transfers.** The statistics database is in the EU. Cloudflare and its service providers can process data elsewhere, including in the US. Cloudflare says it uses the EU–US Data Privacy Framework and its UK Extension for covered US transfers. For transfers requiring contractual safeguards, its data processing addendum provides for European Commission standard contractual clauses and, for UK transfers, the UK Addendum. See www.cloudflare.com/cloudflare-customer-dpa/ or use Contact Developer to request a copy of the safeguards.

**Security checks.** To stop a signed request being reused, the database keeps a hash of a random challenge and its expiry minute. Challenges expire within three minutes. An hourly cleanup normally removes the hash within an hour after expiry. To avoid double counting retries, it keeps a hash of the random workout code and an expiry hour for about seven days. These records can link attempts for the same submission. They are stored separately from the counts.

**Counts.** The database stores daily totals by receipt date, without your IP address or a copy of the workout submission. Small counts may still reveal individual measurements. After about four weeks, daily counts are combined or discarded. I normally keep weekly and monthly totals for the current UTC month and the previous 23 months. Weeks are dated by their Monday. To study long-term trends, I may keep anonymous totals indefinitely after reviewing whether someone could reasonably be identified. Scheduled cleanup removes all other older counts, including any with fewer than five observations. Cloudflare’s database recovery history can retain earlier versions for up to seven more days on the Free plan.

**Copies I download.** I keep downloaded dashboards and spreadsheets private. I review them regularly and delete copies I no longer need. The same retention rules apply to downloaded counts. You control your own workout exports.

## Recording a workout

The phone uses GPS to record your route and calculate distance, pace and speed. The watch reads heart rate and steps from Pebble Health when available. The watch and phone keep settings and recovery information for interrupted activities. The phone stores up to 10 recent activities, including times, GPS points, diagnostics, heart-rate samples and summaries. New saves replace the oldest entries. If space runs low, Pacelet can remove detailed samples from activities already uploaded to Strava sooner.

## Exports and Strava

TCX files can include precise routes, timestamps and heart rate. Anyone you share a file with can read those details. Keep exported copies and diagnostic logs private.

Strava is optional. You supply your own Strava API client. Pacelet stores its client ID, client secret and tokens in the app’s local storage on your phone until you replace or clear them or clear the app data. When you connect or upload, Pacelet communicates directly with Strava. Manual retries and automatic uploads can send the full TCX activity to Strava. Manage uploaded copies in Strava and exported files wherever you saved them.

## Your rights and questions

You can ask for access to your personal data, corrections, deletion, a restriction on processing or a portable copy. You may also have the right to object. Which rights apply depends on the processing. I may be unable to locate an individual contribution in pooled statistics. You may also complain to the UK Information Commissioner’s Office at ico.org.uk/for-the-public/how-to-make-a-data-protection-complaint/ or your local data protection authority.

For privacy questions, data protection requests or complaints, open Pacelet’s listing in the Pebble App Store and select **Contact Developer** to reach Liam Cordelle.

For general questions, suggestions and bug reports, use GitHub Issues at github.com/LiamCordelle/pacelet/issues. **GitHub Issues are public.** Never post personal details, workouts, health information, locations, credentials or logs there.
