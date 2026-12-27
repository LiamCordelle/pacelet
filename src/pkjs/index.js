var ActivityStore = require('./activity_store');
var ActivityRecovery = require('./activity_recovery');
var ConfigPage = require('./config_page');
var GpsService = require('./gps_service');
var HistoryMessages = require('./history_messages');
var Strava = require('./strava');
var StravaService = require('./strava_service');
var Telemetry = require('./telemetry');
var TelemetryDelivery = require('./telemetry_delivery');
var TrackerCore = require('./tracker_core');
var projectRoute = require('./route_preview');

function log(message) {
  console.log(message);
}

function nowMs() {
  return Date.now ? Date.now() : new Date().getTime();
}

function hrZoneThresholdsFromSettings(settings) {
  return [
    settings.hrZone1Bpm,
    settings.hrZone2Bpm,
    settings.hrZone3Bpm
  ];
}

var outbound = [];
var sending = false;

function sendNextMessage() {
  if (sending || !outbound.length) { return; }
  sending = true;
  var next = outbound[0];
  Pebble.sendAppMessage(next.dictionary, function() {
    if (next.success) { log(next.success); }
    outbound.shift();
    sending = false;
    sendNextMessage();
  }, function() {
    next.attempt += 1;
    if (next.attempt < 3) {
      setTimeout(function() {
        sending = false;
        sendNextMessage();
      }, 300 * next.attempt);
    } else {
      if (next.failure) { log(next.failure); }
      outbound.shift();
      sending = false;
      sendNextMessage();
    }
  });
}

function sendMessage(dictionary, successMessage, failureMessage) {
  outbound.push({ dictionary: dictionary, success: successMessage,
    failure: failureMessage, attempt: 0 });
  sendNextMessage();
}

var usageScope = require('./usage_scope');
var sharing = usageScope.sharing === true;
var choiceKey = sharing ? 'SHARING_CHOICE' : 'USAGE_CHOICE';
var signalKey = sharing ? 'SHARING_SIGNALS' : 'USAGE_SIGNALS';
var store = ActivityStore.createActivityStore({
  sharing: sharing,
  storage: localStorage,
  normalizeSettings: Strava.copyDefaults,
  log: log
});

var Diagnostics = require('./delivery_diagnostics');
function diagnostic(code) {
  if (sharing) { Diagnostics.record(store, code); }
}

// Only the isolated package builder supplies a transport. The ordinary
// and consent-review builds have no endpoint or release credentials.
var usage = Telemetry.createTelemetry({
  store: store,
  nowMs: nowMs,
  diagnostic: diagnostic,
  periodStore: sharing ? store : null,
  recoveryStore: sharing ? store : null,
  delivery: sharing ? TelemetryDelivery.createBatchDelivery({
    enabled: typeof usageScope.transport === 'function',
    transport: usageScope.transport,
    diagnostic: diagnostic,
    submissionStore: {
      getSubmissions: store.getSubmissions,
      saveHistoryQueue: store.saveHistoryQueue,
      setSubmissions: store.setSubmissions
    },
    canSend: function() { return store.getUsageChoice() === 2; }
  }) : null
});

var tracker = TrackerCore.createTrackerCore({
  appVersion: require('../../package.json').version,
  hrZoneThresholds:
      hrZoneThresholdsFromSettings(store.getSettings())
});

var recovery;

function handleRecoveryPosition(position) {
  if (!recovery || !recovery.isResumePending()) { return; }
  if (recovery.tryPendingResume(position)) {
    diagnostic('resumed');
    usage.outcome('recovery', 'resumed');
    log('Recovered activity resumed after GPS lock');
    sendActivityStateToWatch('ACTIVITY RESUMED');
  } else if (!recovery.isResumePending()) {
    sendActivityStateToWatch('RESUME MANUALLY');
  }
}

var gps = GpsService.createGpsService({
  geolocation: navigator.geolocation,
  tracker: tracker,
  sendMessage: sendMessage,
  lockAccuracyM: TrackerCore.constants.LOCK_ACCURACY_M,
  nowMs: nowMs,
  log: log,
  onAcquisition: usage.acquisition,
  onPosition: handleRecoveryPosition
});

recovery = ActivityRecovery.createActivityRecovery({
  tracker: tracker,
  store: store,
  nowMs: nowMs,
  log: log
});

var restoredActivity = recovery.restore();
if (restoredActivity) { usage.restore(tracker.getActiveActivity().id); }

// Fold synchronous upload startup into the single FINISH acknowledgement.
var finishingActivityId = '';

var strava = StravaService.createStravaService({
  store: store,
  request: StravaService.createHttpRequest(XMLHttpRequest),
  log: log,
  onActivityUpdate: function(activityId, patch) {
    if (patch.stravaStatus === 'uploaded') { diagnostic('uploaded'); }
    if (patch.stravaStatus === 'failed') { diagnostic('uploadFailed'); }
    usage.outcome('strava', patch.stravaStatus);
    if (patch.stravaStatus === 'uploaded') { usage.uploaded(activityId); }
    if (activityId === finishingActivityId) { return; }
    var activity = store.getActivity(activityId);
    log('Strava activity updated');
    sendUploadStateToWatch(activity);
    sendHistoryToWatch(HistoryMessages.activityStatusMessage(activity));
  }
});

function anyUploadPending() {
  return store.getActivities().some(function(activity) {
    return activity.stravaStatus === 'uploading' ||
      activity.stravaStatus === 'processing';
  });
}

function sendUploadStateToWatch(activity) {
  var message = { UPLOAD_PENDING: anyUploadPending() ? 1 : 0 };
  if (activity) {
    message.ACTIVITY_ID = activity.id;
    message.STRAVA_STATUS = HistoryMessages.stravaStatusCode(activity);
  }
  sendMessage(message);
}

function sendSettingsToWatch() {
  sendMessage(addSettingsToDictionary({}), null, 'Settings send failed');
}

function addSettingsToDictionary(dictionary) {
  var settings = store.getSettings();
  dictionary[choiceKey] = store.getUsageChoice();
  dictionary.DARK_MODE = 0;
  dictionary.MOTION_MODE = settings.motionMode;
  dictionary.HR_ZONE_1_BPM = settings.hrZone1Bpm;
  dictionary.HR_ZONE_2_BPM = settings.hrZone2Bpm;
  dictionary.HR_ZONE_3_BPM = settings.hrZone3Bpm;
  return dictionary;
}

function sendActivityStateToWatch(message, includeSettings, pauseWindows) {
  var dictionary = recovery.stateDictionary(message);
  if (pauseWindows) { dictionary.PAUSE_WINDOWS = pauseWindows; }
  if (includeSettings) {
    addSettingsToDictionary(dictionary);
  }
  sendMessage(dictionary, null, 'Activity state send failed');
}

function startActivity(typeValue) {
  var position = gps.getLatestPosition();
  var started;
  if (recovery.storageBlocked()) {
    if (recovery.restore()) { usage.restore(tracker.getActiveActivity().id); }
    if (recovery.storageBlocked()) {
      gps.stopIfIdle();
      sendActivityStateToWatch('STORAGE UNAVAILABLE');
      return;
    }
  }
  if (tracker.getActiveActivity()) {
    sendActivityStateToWatch(recovery.isRecoveryPending() ?
      'RECOVERY REQUIRED' : '');
    return;
  }
  if (!tracker.canStartFromPosition(position)) {
    gps.start();
    gps.sendGpsStatus(true);
    sendActivityStateToWatch('GPS LOST');
    return;
  }

  started = tracker.startActivity(position, typeValue);
  if (!started) {
    return;
  }
  diagnostic('start');
  usage.start(started.id);
  recovery.recordStarted();
  gps.start();
  gps.sendActivityUpdate(true);
  sendActivityStateToWatch('');
}

function pauseActivity(activityId, pauseWindows) {
  if (!recovery.matchesActivity(activityId)) {
    sendActivityStateToWatch('SESSION CHANGED');
    return;
  }
  if (recovery.isRecoveryPending()) {
    sendActivityStateToWatch('RECOVERY REQUIRED');
    return;
  }
  var applied = pauseWindows ? tracker.reconcileWatchState(pauseWindows, true) :
      tracker.pauseActivity();
  if (pauseWindows && !applied) {
    sendActivityStateToWatch('PAUSE SYNC FAILED');
    return;
  }
  if (applied) {
    recovery.recordPaused();
    gps.sendActivityUpdate(true);
  }
  sendActivityStateToWatch('', false, pauseWindows);
}

function resumeActivity(activityId, pauseWindows) {
  if (!recovery.matchesActivity(activityId)) {
    sendActivityStateToWatch('SESSION CHANGED');
    return;
  }
  if (recovery.isRecoveryPending()) {
    sendActivityStateToWatch('RECOVERY REQUIRED');
    return;
  }
  var applied = pauseWindows ?
      tracker.reconcileWatchState(pauseWindows, false) :
      tracker.resumeActivity(gps.getLatestPosition());
  if (pauseWindows && !applied) {
    sendActivityStateToWatch('PAUSE SYNC FAILED');
    return;
  }
  if (applied) {
    recovery.recordResumed();
    gps.sendActivityUpdate(true);
  }
  sendActivityStateToWatch('', false, pauseWindows);
}

function resumeRecoveredActivity(activityId, automatic) {
  var result = recovery.requestResume(
    activityId, gps.getLatestPosition(), automatic);
  if (result === 'waiting') {
    gps.start();
    sendActivityStateToWatch('WAITING FOR GPS');
    return;
  }
  if (result === 'resumed') {
    diagnostic('resumed');
    usage.outcome('recovery', 'resumed');
    gps.start();
    gps.sendActivityUpdate(true);
    sendActivityStateToWatch('ACTIVITY RESUMED');
    return;
  }
  sendActivityStateToWatch('RECOVERY UNAVAILABLE');
}

function discardRecoveredActivity(activityId) {
  if (!recovery.matchesActivity(activityId)) {
    sendActivityStateToWatch('SESSION CHANGED');
    return;
  }
  if (recovery.discard(activityId)) {
    diagnostic('discarded');
    usage.outcome('recovery', 'discarded');
    gps.stopIfIdle();
    sendActivityStateToWatch('ACTIVITY DISCARDED');
  } else {
    sendActivityStateToWatch('DISCARD FAILED');
  }
}

function sendFinishedSummary(finishedActivity) {
  sendMessage({
    ACTIVITY_STATE: ActivityRecovery.STATE_NONE,
    SUMMARY_DISTANCE_M: finishedActivity.summaryDistanceM ||
      finishedActivity.distanceM || 0,
    SUMMARY_MOVING_S: finishedActivity.movingTimeS || 0,
    SUMMARY_HR: HistoryMessages.hrSummaryString(finishedActivity),
    STRAVA_STATUS: HistoryMessages.stravaStatusCode(finishedActivity),
    UPLOAD_PENDING: anyUploadPending() ? 1 : 0,
    SUMMARY_POINTS: finishedActivity.points ?
      finishedActivity.points.length : 0,
    ACTIVITY_ID: finishedActivity.id,
    RECOVERY_MESSAGE: ''
  }, 'Activity saved', 'Activity summary send failed');
}

function finishActivity(activityId, pauseWindows) {
  var finishedActivity =
      tracker.getActiveActivity();
  var saved;
  var alreadySaved;
  if (!finishedActivity) {
    alreadySaved = activityId ? store.getActivity(activityId) : null;
    if (alreadySaved) {
      sendFinishedSummary(alreadySaved);
    } else {
      sendActivityStateToWatch('NO ACTIVE ACTIVITY');
    }
    return;
  }
  if (activityId && finishedActivity.id !== activityId) {
    sendActivityStateToWatch('SESSION CHANGED');
    return;
  }

  var recovered = recovery.isRecoveryPending();
  if (pauseWindows && (!recovered || pauseWindows.length) &&
      !tracker.reconcileWatchState(pauseWindows, true, recovered)) {
    sendActivityStateToWatch('PAUSE SYNC FAILED');
    return;
  }

  recovery.checkpoint();
  finishedActivity = tracker.finishActivity(gps.getLatestPosition());
  var preferences = store.getSettings();
  saved = store.saveActivity(finishedActivity,
    preferences.stravaAutoUpload && Strava.isConfigured(preferences));
  diagnostic(saved ? 'saved' : 'failed');
  recovery.recordFinished(saved);
  var diagnostics = finishedActivity.gpsDiagnostics;
  var counts = diagnostics && diagnostics.counts || {};
  // The watch must pause to finish. Exclude time in the confirmation UI
  // and count only interruptions that ended in a resume.
  var end = finishedActivity.pausedAt || finishedActivity.finishedAt;
  var elapsed = Math.round((end - finishedActivity.startedAt) / 1000);
  var windows = finishedActivity.watchPauseWindows;
  var pauses = windows ? windows.length : counts.pause || 0;
  if (finishedActivity.paused && pauses) { pauses--; }
  if (saved && recovered) {
    diagnostic('savedDraft');
    usage.outcome('recovery', 'saved');
  }
  usage.finish(saved, finishedActivity.type, finishedActivity.summaryDistanceM,
    finishedActivity.movingTimeS, elapsed, pauses,
    counts.gap || 0, counts.recovered || 0, finishedActivity.id);
  if (!saved) {
    recovery.restore(finishedActivity);
    sendActivityStateToWatch('SAVE FAILED');
    return;
  }
  finishingActivityId = finishedActivity.id;
  try {
    strava.maybeUpload(finishedActivity);
  } finally {
    finishingActivityId = '';
    // Use the persisted status, not the tracker snapshot, so the watch can
    // enter upload directly or accurately show a local-only save or an upload failure.
    var stored = store.getActivity(finishedActivity.id) || finishedActivity;
    sendFinishedSummary(stored);
    if (stored.stravaStatus && stored.stravaStatus !== 'not_uploaded') {
      sendHistoryToWatch(HistoryMessages.activityStatusMessage(stored));
    }
    gps.stopIfIdle();
  }
}

function sendHistoryToWatch(notice) {
  var payload = HistoryMessages.buildHistoryPayload(
    store.getActivities(), notice
  );
  log('Sending history to watch: ' + payload.count + ' items' +
      (payload.message ? ' - ' + payload.message : ''));
  sendMessage({
    HISTORY_COUNT: payload.count,
    HISTORY_ITEMS: payload.items,
    HISTORY_HR: payload.hr,
    HISTORY_MESSAGE: payload.message
  }, null, 'History send failed');
}

function openConfiguration(notice) {
  var pendingExport = store.getPendingTcxExportActivity();
  var url;
  var pendingId = store.getPendingTcxExportActivityId();

  if (pendingExport && pendingExport.rawDataPruned) {
    store.clearPendingTcxExport();
    pendingExport = null;
    pendingId = '';
    notice = 'Track archived to Strava. Export it from Strava.';
  }

  if (pendingExport) {
    url = ConfigPage.buildExportUrl(pendingExport);
    log('Opening pending TCX export page');
    Pebble.openURL(url);
    return;
  }
  if (pendingId) {
    log('Clearing stale pending TCX export');
    store.clearPendingTcxExport();
    notice = notice || 'Pending TCX export was not found.';
  }

  var summaries = store.activitySummaries();
  url = ConfigPage.buildConfigUrl(
    store.getSettings(),
    summaries,
    notice || '',
    store.getUsageChoice(),
    store.historyUsed(),
    sharing ? Diagnostics.summary(store, summaries) : ''
  );
  log('Opening Pacelet config page (' + url.length + ' chars)');
  Pebble.openURL(url);
}

function prepareActivityTcx(activity, source) {
  var result = queueActivityTcx(activity, source);
  usage.outcome('tcx', result.ok ? 'prepared' : 'failed');
  return result;
}

function queueActivityTcx(activity, source) {
  if (!activity) {
    log('TCX export failed: activity not found');
    return {
      ok: false,
      message: 'TCX export failed: activity not found.'
    };
  }

  if (activity.rawDataPruned) {
    return { ok: false, message: 'Track archived to Strava. Export it from Strava.' };
  }

  if (!store.setPendingTcxExport(activity.id)) {
    return { ok: false, message: 'Could not prepare TCX export.' };
  }
  log('Prepared TCX export from ' + source);
  return {
    ok: true,
    message: 'TCX ready. Open settings on phone.'
  };
}

function exportActivityTcx(activityId) {
  return prepareActivityTcx(store.getActivity(activityId), 'config');
}

function exportHistoryTcx(index) {
  var activity = HistoryMessages.selectedActivity(store.getActivities(), index);
  var result = prepareActivityTcx(activity, 'watch history index ' + index);
  sendHistoryToWatch(result.message);
}

function retryStravaUpload(activityId) {
  usage.outcome('strava', 'retry');
  var activity = store.getActivity(activityId);
  var result = strava.retryActivity(activity);
  log(result.message);
  return result;
}

function retryHistoryStrava(index) {
  usage.outcome('strava', 'retry');
  var activity = HistoryMessages.selectedActivity(store.getActivities(), index);
  var result;
  if (!activity) {
    log('Watch history Strava retry failed: activity index ' + index +
        ' not found');
    sendHistoryToWatch('Activity not found.');
    return;
  }

  log('Watch requested Strava retry');
  result = strava.retryActivity(activity);
  log(result.message);
  sendHistoryToWatch(result.message);
}

function hasSettingsPayload(payload) {
  return typeof payload.motionMode !== 'undefined' ||
      typeof payload.darkMode !== 'undefined' ||
      typeof payload.hrZone1Bpm !== 'undefined' ||
      typeof payload.stravaEnabled !== 'undefined' ||
      typeof payload.stravaClientId !== 'undefined';
}

function saveConfiguration(payload) {
  var settings = store.setSettings(payload);
  if (!settings) {
    openConfiguration('Settings could not be saved. Check phone storage and verify your Strava connection before retrying.');
    return;
  }
  var hadAuthorizationCode = !!settings.stravaAuthorizationCode;

  tracker.setHrZoneThresholds(
    hrZoneThresholdsFromSettings(settings)
  );
  sendSettingsToWatch();
  log('Settings saved');

  strava.exchangeAuthorizationCode(function(authErr) {
    var currentSettings = store.getSettings();
    if (authErr) {
      log('Strava authorization failed');
      if (hadAuthorizationCode) {
        log('Generate a fresh authorization code and try again.');
      }
    } else if (hadAuthorizationCode &&
        currentSettings.stravaRefreshToken) {
      log('Strava connected. The refresh token was saved and the one-time authorization code was cleared.');
    }
  });
}

function handleConfigPayload(payload) {
  var actionResult;

  log('Config action received: ' + (payload.action || 'save_settings'));
  if (payload.action === 'export_tcx') {
    actionResult = exportActivityTcx(payload.activityId);
    if (!actionResult.ok) {
      log(actionResult.message);
    }
    return;
  }
  if (payload.action === 'retry_strava') {
    actionResult = retryStravaUpload(payload.activityId);
    log(actionResult.message);
    return;
  }
  if (payload.action === 'clear_pending_tcx_export') {
    store.clearPendingTcxExport();
    log('Pending TCX export cleared.');
    return;
  }
  if (payload.action && payload.action !== 'save_settings') {
    log(
      'Unknown configuration action: ' + payload.action
    );
    return;
  }
  var choice = sharing ? payload.sharingChoice : payload.usageChoice;
  var includeHistory = sharing && usageScope.settingsOnly && choice === 3 && !store.historyUsed();
  if (includeHistory) { choice = 2; }
  if (choice === 1 || choice === 2) {
    if (choice === 1 || store.getUsageChoice() !== 2) { usage.reset(); }
    if (!store.setUsageChoice(choice)) {
      sendSettingsToWatch();
      openConfiguration('Could not save your privacy choice. Check phone storage and try again.');
      return;
    }
    if (includeHistory && !usage.shareHistory()) {
      sendSettingsToWatch();
      openConfiguration('Sharing is on for future activities. Recent activities could not be queued. Check phone storage and try again.');
      return;
    }
  }
  if (sharing && store.getUsageChoice() === 2 && typeof payload.localDiagnostics === 'boolean') {
    if (payload.localDiagnostics !== !!store.getDiagnosticEvents() &&
        !store.setDiagnosticEvents(payload.localDiagnostics ? [] : null)) {
      openConfiguration('Could not change local diagnostics. Check phone storage and try again.');
      return;
    }
  }
  if (!hasSettingsPayload(payload)) {
    if (choice === 1 || choice === 2) { sendSettingsToWatch(); return; }
    if (typeof payload.localDiagnostics === 'boolean') { return; }
    log(
      'No settings or activity action was received.'
    );
    return;
  }

  saveConfiguration(payload);
}

function handleAppMessage(payload) {
  if (payload[choiceKey] === 1 || payload[choiceKey] === 2) {
    // Watch invitations can answer only an open question. A delayed retry
    // must never override an explicit preference on the phone.
    var reply = {};
    reply[choiceKey] = usageScope.settingsOnly && payload[choiceKey] === 2 ? store.getUsageChoice() :
      store.answerUsageInvitation(payload[choiceKey]);
    sendMessage(reply);
  }
  if (payload[signalKey]) { usage.signals(payload[signalKey]); }
  if (payload.CANCEL_GPS_SEARCH) { gps.cancelSearch(payload.GPS_REQUEST_ID); }
  if (payload.REQUEST_GPS) {
    gps.start(payload.GPS_REQUEST_ID);
  }
  if (payload.REQUEST_ROUTE) {
    var activity = tracker.getActiveActivity();
    if (activity && activity.id === payload.ACTIVITY_ID) {
      usage.feature('route');
      sendMessage({
        ACTIVITY_ID: activity.id,
        ROUTE_POINTS: projectRoute(activity.points)
      });
    }
  }
  if (payload.REQUEST_SETTINGS && !payload.REQUEST_ACTIVITY_STATE) {
    sendSettingsToWatch();
  }
  if (payload.REQUEST_ACTIVITY_STATE) {
    if (!recovery.isRecoveryPending()) { recovery.checkpoint(); }
    sendActivityStateToWatch('', !!payload.REQUEST_SETTINGS);
    if (!tracker.getActiveActivity()) sendUploadStateToWatch(store.getActivities()[0]);
  }
  if (payload.REQUEST_HISTORY) {
    usage.feature('history');
    log('Watch requested activity history');
    sendHistoryToWatch('History refreshed.');
  }
  if (payload.START_ACTIVITY) {
    startActivity(payload.ACTIVITY_TYPE);
  }
  if (payload.PAUSE_ACTIVITY) {
    pauseActivity(payload.ACTIVITY_ID, payload.PAUSE_WINDOWS);
  }
  if (payload.RESUME_ACTIVITY) {
    resumeActivity(payload.ACTIVITY_ID, payload.PAUSE_WINDOWS);
  }
  if (payload.FINISH_ACTIVITY) {
    finishActivity(payload.ACTIVITY_ID, payload.PAUSE_WINDOWS);
  }
  if (payload.RECOVER_ACTIVITY) {
    resumeRecoveredActivity(payload.ACTIVITY_ID, payload.AUTO_RESUME === 1);
  }
  if (payload.DISCARD_ACTIVITY) {
    discardRecoveredActivity(payload.ACTIVITY_ID);
  }
  if (payload.EXPORT_HISTORY_TCX) {
    exportHistoryTcx(payload.HISTORY_SELECTED_INDEX);
  }
  if (payload.RETRY_HISTORY_STRAVA) {
    retryHistoryStrava(payload.HISTORY_SELECTED_INDEX);
  }
  if (typeof payload.HR_BPM !== 'undefined') {
    tracker.recordHr(payload.HR_BPM);
  }
  if (payload.HR_BPM_BATCH && payload.ACTIVITY_ID &&
      recovery.matchesActivity(payload.ACTIVITY_ID)) {
    tracker.recordHrBatch(payload.HR_BPM_BATCH);
  }
}

Pebble.addEventListener('ready', function() {
  log('Pacelet ready');
  diagnostic('ready');
  if (restoredActivity) { diagnostic('restore'); }
  usage.ready();
  if (store.getUsageChoice() === 2) {
    var preferences = store.getSettings();
    var platform = navigator.platform;
    var os = platform === 'Android' ? 'android' :
      platform === 'iPhone' || platform === 'iPad' ? 'ios' : '';
    usage.settings(preferences.motionMode, preferences.stravaEnabled,
      Strava.isConfigured(preferences), preferences.stravaAutoUpload, os);
    if (restoredActivity) { usage.outcome('recovery', 'offered'); }
  }
  if (restoredActivity) {
    gps.start();
  }
  sendActivityStateToWatch('', true);
  sendUploadStateToWatch();
  strava.resumePendingUploads();
});

Pebble.addEventListener('showConfiguration', function() {
  openConfiguration('');
});

Pebble.addEventListener('webviewclosed', function(event) {
  var payload;
  if (!event || !event.response) {
    return;
  }

  try {
    payload = ConfigPage.parseResponse(event.response);
    if (!payload) {
      return;
    }
    handleConfigPayload(payload);
  } catch (err) {
    log('Config parse failed');
  }
});

Pebble.addEventListener('appmessage', function(event) {
  handleAppMessage(event.payload || {});
});
