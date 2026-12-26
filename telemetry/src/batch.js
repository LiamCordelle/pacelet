// Only the signed schema 3 service imports the batch validator. Derived cells
// have no corresponding input labels and cannot be supplied by the client.
import {validReport} from './validation.js';
import {periodFor,volumeStatement} from './counters.js';

const single = new Set(['activity','weekday','gps_gaps','gps_recoveries','first_sport',
  'weekly_active','monthly_active','consecutive_weeks','consecutive_months',
  'months_since_first','return_days','lifetime_milestone','monthly_milestone',
  'app_version','motion','platform','strava_enabled','strava_configured','strava_auto']);
const requiresSave = new Set(['weekday','gps_gaps','gps_recoveries','first_sport',
  'weekly_active','monthly_active','consecutive_weeks','consecutive_months',
  'months_since_first','return_days','lifetime_milestone','monthly_milestone']);

export function validBatch(value) {
  // Schema 3 remains available to the volatile pilot. Durable workouts
  // require one random ID inside the signed body, never a phone activity ID.
  const durable=value?.schema===4;
  if (durable && (typeof value.submission!=='string' || !/^[0-9a-f]{32}$/.test(value.submission))) return false;
  if ((!durable && value?.schema!==3) || Object.keys(value).length!==(durable?3:2) || !Array.isArray(value.counters) ||
      !value.counters.length || value.counters.length>48) return false;
  const seen=new Set(), unique=new Map();
  let sport, saved=false, units=0;
  for (const row of value.counters) {
    if (!row || typeof row.bin!=='string' || typeof row.metric!=='string' ||
        Object.keys(row).length!==(Object.hasOwn(row,'activity')?4:3)) return false;
    const {bin,count,...rest}=row;
    if (!validReport({...rest,schema:2,bins:{[bin]:count}})) return false;
    const id=[row.metric,row.activity,bin].join('|');
    units+=count;
    if (seen.has(id) || units>128) return false;
    seen.add(id);
    if (single.has(row.metric) || (row.activity && row.metric!=='weekly_km')) {
      if (count!==1 || unique.has(row.metric)) return false;
      unique.set(row.metric,row);
    }
    if (row.metric==='activity') sport=bin;
    if (row.metric==='save' && bin==='saved') {
      if (count!==1) return false;
      saved=true;
    }
  }
  if (value.counters.some(r=>r.metric.startsWith('history_'))) {
    const type=value.counters.find(r=>r.metric==='history_activity')?.bin;
    const metrics=new Set(['history_activity','history_distance','history_moving_duration',
      type==='cycling'?'history_speed':'history_pace']);
    return durable && !!type && value.counters.length>=3 &&
      value.counters.every(r=>r.count===1 && metrics.delete(r.metric) && (!r.activity || r.activity===type)) &&
      !metrics.has('history_distance') && !metrics.has('history_moving_duration');
  }
  if (saved!==Boolean(sport)) return false;
  for (const row of value.counters) {
    if (!saved && requiresSave.has(row.metric)) return false;
    if (row.activity && row.metric!=='weekly_km' && row.activity!==sport) return false;
  }
  if (!saved) return !durable;
  if (unique.has('first_sport') && (unique.get('first_sport').bin!==sport || unique.has('return_days'))) return false;
  if (!['distance','moving_duration','elapsed_duration','pauses','gps_gaps','gps_recoveries']
    .every(metric=>unique.has(metric))) return false;
  // Rounding permits a positive distance or duration to appear in the zero bin.
  const moving=parseInt(unique.get('moving_duration').bin,10);
  const elapsed=parseInt(unique.get('elapsed_duration').bin,10);
  return moving<=elapsed;
}

export const paired = new Set(['distance_pace','distance_speed','sport_weekday']);

export function validCell(metric,activity,bin) {
  if (!paired.has(metric) || typeof bin!=='string') return false;
  const valid=(name,label,sport)=>validReport({schema:2,metric:name,
    ...(sport?{activity:sport}:{}),bins:{[label]:1}});
  if (metric==='sport_weekday') return valid('activity',activity) && valid('weekday',bin);
  const parts=bin.split('|');
  return parts.length===2 && valid('distance',parts[0],activity) &&
    valid(metric==='distance_speed'?'speed':'pace',parts[1],activity);
}

// Exactly two dimensions. Duration already has sport as its second dimension.
export function derive(counters) {
  const bin=metric=>counters.find(c=>c.metric===metric)?.bin;
  const activity=bin('activity');
  const cells=[];
  if (!activity) return cells;
  const rate=activity==='cycling'?'speed':'pace';
  if (bin('distance') && bin(rate)) {
    cells.push({metric:'distance_'+rate,activity,bin:bin('distance')+'|'+bin(rate),count:1});
  }
  if (bin('weekday')) cells.push({metric:'sport_weekday',activity,bin:bin('weekday'),count:1});
  return cells;
}

export const batchLimits={reports:900,units:35000,bin:800};
export function batchStatements(db,report,now) {
  const day=new Date(now).toISOString().slice(0,10);
  const cells=report.counters.concat(derive(report.counters));
  const units=report.counters.reduce((sum,r)=>sum+r.count,0);
  // Durable saves also write a receipt and its expiry index.
  const statements=[
    db.prepare(`INSERT INTO batch_budget VALUES (?,1,?)
      ON CONFLICT(day) DO UPDATE SET reports=reports+1,writes=writes+excluded.writes`).bind(day,(report.schema===4?5:3)+cells.length),
    volumeStatement(db,day,units,batchLimits)
  ];
  // Stay under D1's 100 bound parameters per statement. All chunks are
  // submitted in the same db.batch transaction as the replay reservation.
  for (let i=0;i<cells.length;i+=16) {
    const rows=cells.slice(i,i+16);
    statements.push(db.prepare(`INSERT INTO daily_bins (day,period,metric,activity,bin,count)
      VALUES ${rows.map(()=>'(?,?,?,?,?,?)').join(',')}
      ON CONFLICT(day,metric,activity,bin) DO UPDATE SET count=count+excluded.count`)
      .bind(...rows.flatMap(r=>[day,periodFor(r.metric,now),r.metric,r.activity??'',r.bin,r.count])));
  }
  return statements;
}
