// UTC calendar indices stay on the phone. Only completed periods contribute
// totals. The first subsequent launch or activity closes a period once.
var TYPES = ['walking', 'running', 'cycling'];
var DAY = 86400000;

function capped(n, limit) {
  return n >= limit ? limit + '_plus' : String(n);
}

function closeMonth(month, add) {
  add('monthly_activities', capped(month.count, 31));
  add('monthly_days', month.days);
  var used = TYPES.filter(function(type) { return month.types[type] > 0; });
  add('monthly_sports', used.join('_'));
  var max = Math.max(month.types.walking, month.types.running, month.types.cycling);
  var top = used.filter(function(type) { return month.types[type] === max; });
  add('primary_sport', top.length === 1 ? top[0] : 'tie');
}

function closeWeek(week, add) {
  add('weekly_activities', capped(week.count, 15));
  add('weekly_days', week.days);
  add('weekly_minutes', capped(30 * Math.round(week.minutes / 30), 1200));
  TYPES.forEach(function(type) {
    if (week.distance[type] !== undefined) {
      add('weekly_km', capped(5 * Math.round(week.distance[type] / 50), 300), type);
    }
  });
}

function update(store, time, increment, workout) {
  var day = Math.floor(time / DAY);
  var week = Math.floor((day + 3) / 7);
  var date = new Date(time);
  var month = date.getUTCFullYear() * 12 + date.getUTCMonth();
  var state = store.getUsageCounters();
  if (!state || state.schema !== 2) {
    if (!workout) { return; }
    state = {schema: 2, firstMonth: month, lifetime: 0, weekRun: 0, monthRun: 0};
  }
  if (!isFinite(month) || day < state.lastDay) { return; }
  var changes = [];
  function add(metric, value, type) { changes.push([metric, value, type]); }

  if (state.today && day > state.lastDay) {
    add('activities_per_day', capped(state.today, 4));
    state.today = 0;
  }
  if (state.week && week > state.lastWeek) {
    closeWeek(state.week, add);
    state.week = null;
  }
  if (state.month && month > state.lastMonth) {
    closeMonth(state.month, add);
    state.month = null;
  }
  if (workout) {
    if (!state.week) {
      state.weekRun = state.lastWeek === week - 1 ? Math.min(state.weekRun + 1, 52) : 1;
      state.lastWeek = week;
      state.week = {days: 0, minutes: 0, count: 0, distance: {}};
      add('weekly_active', 'active');
      add('consecutive_weeks', capped(state.weekRun, 52));
    }
    if (!state.month) {
      state.monthRun = state.lastMonth === month - 1 ? Math.min(state.monthRun + 1, 24) : 1;
      state.lastMonth = month;
      state.month = {days: 0, count: 0, types: {walking: 0, running: 0, cycling: 0}};
      add('monthly_active', 'active');
      add('consecutive_months', capped(state.monthRun, 24));
      add('months_since_first', capped(month - state.firstMonth, 24));
    }
    if (!state.today) {
      state.week.days++;
      state.month.days++;
    }
    if (state.lifetime) {
      var gap = day - state.lastDay;
      add('return_days', gap <= 14 ? gap : gap <= 30 ? '15_30' : '31_plus');
    } else {
      add('first_sport', workout.type);
    }
    state.today = Math.min((state.today || 0) + 1, 4);
    state.lastDay = day;
    state.lifetime = Math.min(state.lifetime + 1, 101);
    if ([1, 2, 5, 10, 25, 50, 100].indexOf(state.lifetime) >= 0) {
      add('lifetime_milestone', state.lifetime);
    }
    var weekday = date.getUTCDay();
    add('weekday', ['sun','mon','tue','wed','thu','fri','sat'][weekday]);
    state.month.types[workout.type]++;
    state.month.count++;
    if ([5, 10, 20].indexOf(state.month.count) >= 0) {
      add('monthly_milestone', state.month.count);
    }
    state.week.count++;
    // Accumulate rounded minutes and tenths of a kilometre, never tracks.
    state.week.minutes = Math.min(1200, state.week.minutes + Math.round(workout.seconds / 60));
    var distances = state.week.distance;
    distances[workout.type] = Math.min(3000,
      (distances[workout.type] || 0) + Math.round(workout.metres / 100));
  }
  if (changes.length && store.setUsageCounters(state)) {
    changes.forEach(function(change) { increment(change[0], change[1], change[2]); });
  }
}

module.exports = {update: update, types: TYPES};
