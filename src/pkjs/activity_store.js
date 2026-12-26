var USAGE_COUNTERS_KEY = 'paceletUsageCounters';
var USAGE_KEY = 'paceletUsageChoice';
var SETTINGS_KEY = 'pebbleTrackerSettings';
var ACTIVITIES_KEY = 'pebbleTrackerActivities';
var PENDING_TCX_EXPORT_KEY = 'pebbleTrackerPendingTcxExport';
var ACTIVE_ACTIVITY_KEY = 'pebbleTrackerActiveActivity';
var CORRUPT_ACTIVE_ACTIVITY_KEY = 'pebbleTrackerCorruptActiveActivity';
var ACTIVE_ACTIVITY_VERSION = 1;
var MAX_STORED_ACTIVITIES = 10;

function createActivityStore(options) {
  options = options || {};

  var storage = options.storage;
  var sharing = options.sharing === true;
  var scope = sharing ? 3 : 2;
  var withdrawn = false;
  var normalizeSettings = options.normalizeSettings || function(value) {
    return value || {};
  };
  var log = options.log || function() {};
  var maxActivities = options.maxActivities || MAX_STORED_ACTIVITIES;
  var settings = loadSettings();

  // Compact HR on disk while preserving the existing runtime/export shape.
  // The reader accepts old {t,bpm} samples and compact [t,bpm] rows.
  function storageReplacer(key, value) {
    if (key === 'hrSamples' && Array.isArray(value)) {
      return value.map(function(sample) { return [sample.t, sample.bpm]; });
    }
    return value;
  }

  function storageReviver(key, value) {
    if (key === 'hrSamples' && Array.isArray(value)) {
      return value.map(function(sample) {
        return Array.isArray(sample) ? { t: sample[0], bpm: sample[1] } : sample;
      });
    }
    return value;
  }

  function readJson(key, fallback, label) {
    try {
      var raw = storage.getItem(key);
      return raw ? JSON.parse(raw, storageReviver) : fallback;
    } catch (e) {
      log(label + ' read failed');
      return fallback;
    }
  }

  function writeJson(key, value, label, retry) {
    try {
      storage.setItem(key, JSON.stringify(value, storageReplacer));
      return true;
    } catch (e) {
      log(label + ' write failed');
      // Reclaim only raw data already backed up to Strava. Keep summaries and
      // unsynced recordings, including the active draft, intact.
      if (!retry && key !== SETTINGS_KEY) {
        var history = key === ACTIVITIES_KEY ? value : getActivities();
        var i;
        for (i = history.length - 1; i >= 0; i -= 1) {
          if (history[i].stravaStatus === 'uploaded' &&
              !history[i].rawDataPruned) {
            history[i].points = [];
            history[i].hrSamples = [];
            history[i].rawDataPruned = true;
            if (writeJson(ACTIVITIES_KEY, history, 'Compacted history', true)) {
              if (key === ACTIVITIES_KEY ||
                  writeJson(key, value, label, true)) {
                return true;
              }
            }
          }
        }
      }
      return false;
    }
  }

  function removeKey(key, label) {
    try {
      if (storage.removeItem) {
        storage.removeItem(key);
      } else {
        storage.setItem(key, '');
      }
      return true;
    } catch (e) {
      log(label + ' clear failed');
      return false;
    }
  }

  // Separate from Strava's settings snapshots so a token refresh cannot
  // overwrite a privacy decision. A previous preview opt-in cannot cover new metrics.
  function getUsageChoice() {
    if (withdrawn) { return 1; }
    var choice = readJson(USAGE_KEY, 0, 'Usage choice');
    if (choice === 1 || (choice && choice.choice === 1 && choice.historyUsed)) { return 1; }
    return choice && choice.scope === scope && choice.choice === 2 ? 2 : 0;
  }

  function answerUsageInvitation(choice) {
    // A failed read is not evidence that no preference exists.
    try {
      var raw = storage.getItem(USAGE_KEY);
      var previous = raw == null ? null : JSON.parse(raw);
      if (!withdrawn && (raw == null || raw === '2' ||
          (sharing && previous && previous.scope === 2 && previous.choice === 2))) {
        setUsageChoice(choice);
      }
    } catch (e) {
      log('Usage preference unavailable');
    }
    return getUsageChoice();
  }

  // Keep just the one-time import flag across withdrawal, never workout keys.
  function historyUsed() {
    var value = readJson(USAGE_KEY, null, 'Usage choice');
    return !!(sharing && value && value.historyUsed === true);
  }

  function setUsageChoice(choice) {
    if (choice !== 1 && choice !== 2) { return false; }
    if (choice === 2 && getUsageChoice() === 2) { return true; }
    if (choice === 1) { withdrawn = true; }
    // A sharing grant and its calendar live in one record. Replacing the
    // grant on withdrawal clears both atomically. Never import preview totals.
    var cleared = !(sharing || choice === 1) || removeKey(USAGE_COUNTERS_KEY, 'Usage counters');
    var value = choice === 1 ? 1 : {scope: scope, choice: 2};
    if (historyUsed()) {
      if (choice === 1) { value = {choice: 1}; }
      value.historyUsed = true;
    }
    if (writeJson(USAGE_KEY, value, 'Usage choice', true)) {
      withdrawn = choice === 1;
      return choice === 2 || cleared;
    }
    // If saving an opt-out fails, remove any previously stored acceptance.
    if (choice === 1) { removeKey(USAGE_KEY, 'Usage choice'); }
    return false;
  }

  // Keep the calendar and outbox on the grant. Off replaces all three in
  // one write. Never compact a workout to make room for statistics.
  function sharingGrant() {
    if (!sharing || withdrawn) { return null; }
    var grant = readJson(USAGE_KEY, null, 'Sharing choice');
    return grant && grant.scope === scope && grant.choice === 2 ? grant : null;
  }

  function updateGrant(key, value) {
    var grant = sharingGrant();
    if (!grant) { return false; }
    grant[key] = value;
    return writeJson(USAGE_KEY, grant, 'Sharing choice', true);
  }

  function loadSettings() {
    return normalizeSettings(
      readJson(SETTINGS_KEY, null, 'Settings')
    );
  }

  function getSettings() {
    return settings;
  }

  function setSettings(value) {
    settings = normalizeSettings(value);
    writeJson(SETTINGS_KEY, settings, 'Settings');
    return settings;
  }

  function getActivities() {
    return readJson(ACTIVITIES_KEY, [], 'Activity history') || [];
  }

  function getActivity(activityId) {
    var history = getActivities();
    var i;
    for (i = 0; i < history.length; i += 1) {
      if (history[i].id === activityId) {
        return history[i];
      }
    }
    return null;
  }

  function activitySummaries() {
    var history = getActivities();
    var summaries = [];
    var i;
    for (i = 0; i < history.length; i += 1) {
      summaries.push({
        id: history[i].id,
        type: history[i].type,
        startedAt: history[i].startedAt,
        movingTimeS: history[i].movingTimeS,
        distanceM: history[i].distanceM,
        avgHrBpm: history[i].avgHrBpm || 0,
        hrZoneTimeS: history[i].hrZoneTimeS || [0, 0, 0, 0],
        points: history[i].points ? history[i].points.length : 0,
        stravaStatus: history[i].stravaStatus,
        stravaError: history[i].stravaError,
        stravaActivityId: history[i].stravaActivityId,
        stravaUploadStatus: history[i].stravaUploadStatus,
        rawDataPruned: !!history[i].rawDataPruned
      });
    }
    return summaries;
  }

  function saveActivity(activity) {
    var history = getActivities();
    var storedActivity = {
      id: activity.id,
      type: activity.type,
      startedAt: activity.startedAt,
      finishedAt: activity.finishedAt,
      movingTimeS: activity.movingTimeS,
      distanceM: activity.summaryDistanceM,
      points: activity.points,
      hrSamples: activity.hrSamples,
      avgHrBpm: activity.avgHrBpm,
      hrZoneTimeS: activity.hrZoneTimeS,
      hrZoneThresholds: activity.hrZoneThresholds,
      gpsDiagnostics: activity.gpsDiagnostics,
      speedCentiMps: activity.summarySpeedCentiMps,
      stravaStatus: 'not_uploaded'
    };

    history = history.filter(function(existingActivity) {
      return existingActivity.id !== storedActivity.id;
    });
    history.unshift(storedActivity);
    if (history.length > maxActivities) {
      history = history.slice(0, maxActivities);
    }
    return writeJson(ACTIVITIES_KEY, history, 'Activity history');
  }

  function updateActivity(activityId, patch) {
    var history = getActivities();
    var i;
    var key;

    for (i = 0; i < history.length; i += 1) {
      if (history[i].id === activityId) {
        for (key in patch) {
          if (patch.hasOwnProperty(key)) {
            history[i][key] = patch[key];
          }
        }
        return writeJson(ACTIVITIES_KEY, history, 'Activity history update');
      }
    }
    return false;
  }

  function setPendingTcxExport(activityId) {
    return writeJson(
      PENDING_TCX_EXPORT_KEY,
      { activityId: activityId || '' },
      'Pending TCX export'
    );
  }

  function getPendingTcxExportActivityId() {
    var pending = readJson(
      PENDING_TCX_EXPORT_KEY, null, 'Pending TCX export'
    );
    return pending && pending.activityId || '';
  }

  function getPendingTcxExportActivity() {
    return getActivity(getPendingTcxExportActivityId());
  }

  function clearPendingTcxExport() {
    return removeKey(PENDING_TCX_EXPORT_KEY, 'Pending TCX export');
  }

  function saveActiveActivity(activity, checkpointedAt) {
    if (!activity || !activity.id) {
      return false;
    }
    return writeJson(ACTIVE_ACTIVITY_KEY, {
      version: ACTIVE_ACTIVITY_VERSION,
      checkpointedAt: checkpointedAt,
      activity: activity
    }, 'Active activity');
  }

  function quarantineActiveActivity(reason) {
    var raw;
    try {
      raw = storage.getItem(ACTIVE_ACTIVITY_KEY);
      if (raw) {
        storage.setItem(CORRUPT_ACTIVE_ACTIVITY_KEY, raw);
      }
      removeKey(ACTIVE_ACTIVITY_KEY, 'Active activity');
      log('Active activity quarantined: ' + reason);
      return true;
    } catch (e) {
      log('Active activity quarantine failed');
      return false;
    }
  }

  function getActiveActivityDraft() {
    var raw;
    var draft;
    try {
      raw = storage.getItem(ACTIVE_ACTIVITY_KEY);
      if (!raw) {
        return null;
      }
      draft = JSON.parse(raw, storageReviver);
      if (!draft || draft.version !== ACTIVE_ACTIVITY_VERSION ||
          typeof draft.checkpointedAt !== 'number' ||
          !draft.activity || !draft.activity.id) {
        quarantineActiveActivity('invalid draft envelope');
        return null;
      }
      return draft;
    } catch (e) {
      quarantineActiveActivity('draft read failed');
      return null;
    }
  }

  function clearActiveActivity() {
    return removeKey(ACTIVE_ACTIVITY_KEY, 'Active activity');
  }

  return {
    answerUsageInvitation: answerUsageInvitation,
    getUsageChoice: getUsageChoice,
    getUsageCounters: function() {
      if (!sharing) { return readJson(USAGE_COUNTERS_KEY, null, 'Usage counters'); }
      var grant = readJson(USAGE_KEY, null, 'Sharing choice');
      return !withdrawn && grant && grant.scope === scope && grant.choice === 2 ?
        grant.calendar || null : null;
    },
    setUsageCounters: function(value) {
      if (!sharing) { return writeJson(USAGE_COUNTERS_KEY, value, 'Usage counters', true); }
      return updateGrant('calendar', value);
    },
    // This local reference belongs to the current sharing grant. Never infer
    // eligibility from a draft alone, even if sharing is on when it returns.
    startUsageActivity: function(key) {
      return updateGrant('activeKey', key);
    },
    matchesUsageActivity: function(key) {
      var grant = sharingGrant();
      return !!(key && grant && grant.activeKey === key);
    },
    recordRecovery: function(key, result) {
      var grant = sharingGrant();
      if (!key || !grant || grant.activeKey !== key ||
          ['resumed', 'saved', 'discarded'].indexOf(result) < 0) { return; }
      var counts = grant.recovery || {resumed: 0, saved: 0, discarded: 0};
      // Bound the space used in a signed batch even after repeated discards.
      if (counts.resumed + counts.saved + counts.discarded < 16) { counts[result]++; }
      grant.recovery = counts;
      if (result !== 'resumed') { delete grant.activeKey; }
      return writeJson(USAGE_KEY, grant, 'Sharing choice', true);
    },
    recoveryCounts: function() {
      var grant = sharingGrant();
      return grant && grant.recovery;
    },
    getDiagnosticEvents: function() {
      var grant = sharingGrant();
      return grant && Array.isArray(grant.events) ?
        require('./delivery_diagnostics').recent(grant) : null;
    },
    setDiagnosticEvents: function(events) {
      return updateGrant('events', events);
    },
    historyUsed: historyUsed,
    historyMeasurements: function() {
      return getActivities().slice(0, MAX_STORED_ACTIVITIES).filter(function(a) {
        return a && typeof a.id === 'string' && a.id;
      }).map(function(a) {
        return {id: a.id, type: a.type, distanceM: a.distanceM, movingTimeS: a.movingTimeS};
      });
    },
    saveHistoryQueue: function(entries) {
      var grant = sharingGrant();
      if (!grant || grant.historyUsed) { return false; }
      grant.historyUsed = true;
      grant.submissions = entries;
      return writeJson(USAGE_KEY, grant, 'Sharing choice', true);
    },
    getSubmissions: function() {
      var grant = sharingGrant();
      return grant && grant.submissions || [];
    },
    setSubmissions: function(entries, completedKey) {
      var grant = sharingGrant();
      if (!grant) { return false; }
      if (completedKey) {
        // Consume the counts in the very same write that queues their retry.
        delete grant.recovery;
        if (grant.activeKey === completedKey) { delete grant.activeKey; }
      }
      grant.submissions = entries;
      return writeJson(USAGE_KEY, grant, 'Sharing choice', true);
    },
    setUsageChoice: setUsageChoice,
    getSettings: getSettings,
    setSettings: setSettings,
    getActivities: getActivities,
    getActivity: getActivity,
    activitySummaries: activitySummaries,
    saveActivity: saveActivity,
    updateActivity: updateActivity,
    setPendingTcxExport: setPendingTcxExport,
    getPendingTcxExportActivityId: getPendingTcxExportActivityId,
    getPendingTcxExportActivity: getPendingTcxExportActivity,
    clearPendingTcxExport: clearPendingTcxExport,
    saveActiveActivity: saveActiveActivity,
    getActiveActivityDraft: getActiveActivityDraft,
    clearActiveActivity: clearActiveActivity,
    quarantineActiveActivity: quarantineActiveActivity
  };
}

module.exports = {
  SETTINGS_KEY: SETTINGS_KEY,
  ACTIVITIES_KEY: ACTIVITIES_KEY,
  PENDING_TCX_EXPORT_KEY: PENDING_TCX_EXPORT_KEY,
  ACTIVE_ACTIVITY_KEY: ACTIVE_ACTIVITY_KEY,
  CORRUPT_ACTIVE_ACTIVITY_KEY: CORRUPT_ACTIVE_ACTIVITY_KEY,
  ACTIVE_ACTIVITY_VERSION: ACTIVE_ACTIVITY_VERSION,
  MAX_STORED_ACTIVITIES: MAX_STORED_ACTIVITIES,
  createActivityStore: createActivityStore
};
