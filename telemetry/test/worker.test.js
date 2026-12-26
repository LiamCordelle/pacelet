import {reviewQuery} from '../review.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {Miniflare} from 'miniflare';
import {increment, limits, oldestMonth, periodFor, prune, stats} from '../src/counters.js';
import {validReport} from '../src/validation.js';

const migration = ['0001_counters','0002_review','0003_signed_delivery','0004_retention'].map(name =>
  readFileSync('migrations/'+name+'.sql','utf8').replace(/^--.*$/gm,'').trim().replace(/\s+/g,' ')
).join('\n');
const examples = JSON.parse(execFileSync(process.execPath, ['../tools/preview_telemetry.js']));
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const token = 'test-only-token-for-isolated-local-stats';
const headers = {authorization: 'Bearer ' + token};
const sample = {schema: 2, metric: 'distance', activity: 'running', bins: {'5km': 2, '6km': 1}};

async function setup(t, bindings = {}, limit = 120, settings = config, origin = 'http://localhost') {
  const modules = {};
  const signed = settings.main === 'src/production.js' ?
    ['pilot/batch.js','pilot/direct.js','pilot/protocol.js','src/batch.js','src/worker.js','src/closed.js'] : [];
  for (const path of [settings.main, 'src/validation.js', 'src/counters.js', ...signed]) {
    modules[path] = {type: 'esm', contents: readFileSync(path, 'utf8')};
  }
  const rate = settings.ratelimits[0];
  const env = {
    DB: {type: 'd1', id: 'DB'},
    REPORT_LIMIT: {type: 'rate-limit', namespace: rate.namespace_id, simple: {...rate.simple, limit}}
  };
  for (const [key, value] of Object.entries({...settings.vars, STATS_TOKEN: token, ...bindings})) {
    env[key] = {type: 'text', value};
  }
  const worker = new Miniflare({cf: false, logRequests: false, workers: [{config: {
    name: settings.name, compatibilityDate: settings.compatibility_date,
    manifest: {mainModule: settings.main, modulesRoot: process.cwd(), modules},
    env, exports: {}
  }}]});
  t.after(() => worker.dispose());
  const db = await worker.getD1Database('DB');
  await db.exec(migration.replace(/; /g,';\n'));
  const send = (path, init) => worker.dispatchFetch(origin + path, init);
  const post = (data, extra = {}) => send('/v1/report', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify(data), ...extra
  });
  const read = metric => send('/v1/stats?metric=' + metric, {headers});
  return {db, send, post, read, worker};
}

test('every generated phone histogram round-trips separately through Worker and D1', async t => {
  const {post, read, db} = await setup(t);
  const expected = [];
  for (const report of examples) {
    assert.equal((await post(report)).status, 204, report.metric);
    for (const [bin, count] of Object.entries(report.bins)) {
      expected.push({metric: report.metric, activity: report.activity ?? '', bin, count});
    }
  }
  assert.deepEqual((await (await read('pace')).json()).rows, []);
  await prune(db, Date.now()+2*86400000);
  const {results} = await db.prepare('SELECT * FROM accepted_counters').all();
  assert.equal(results.length, expected.length);
  for (const row of results) {
    const {period, ...key} = row;
    assert.equal(period, periodFor(row.metric, Date.now()));
    assert.ok(expected.some(e => e.metric === key.metric && e.activity === key.activity &&
      e.bin === key.bin && e.count === key.count));
    assert.deepEqual(Object.keys(row).sort(), ['activity','bin','count','metric','period']);
  }
  const result = await read('pace');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const body = await result.json();
  assert.equal(body.rows.find(r => r.bin === '4:40-4:49/km').count, 2);
  assert.equal(body.periods, 'utc-month');
  assert.equal((await (await read('weekly_active')).json()).periods, 'utc-week');
});

test('unknown fields, unapproved categories and combined reports are rejected without writes', async t => {
  const {post, db} = await setup(t);
  for (const report of [null, [], examples, {}, {...sample, schema: 1}, {...sample, activity: null},
    {...sample, metric: 'heart_rate'}, {...sample, metric: 'constructor'}, {...sample, userId: 'anything'},
    {...sample, coordinates: [0,0]}, {...sample, timestamp: 123}, {...sample, version: '0.9.1'},
    {...sample, activity: ['running']}, {...sample, activity: 'rowing'}, {...sample, bins: {}},
    {...sample, bins: {'5km': 1, '5.1km': 1}}, {...sample, bins: {'4.6km': 1}},
    {...sample, bins: {'5km': 64, '6km': 1}}, {...sample, bins: Object.fromEntries(
      Array.from({length: 17}, (_,i) => [(i+1)+'km',1]))},
    ...[0, -1, 1.5, true, null, '1', 65].map(count => ({...sample, bins: {'5km': count}})),
    {schema: 2, metric: 'distance', bins: {'5km': 1}},
    {schema: 2, metric: 'activity', activity: 'walking', bins: {walking: 1}},
    {schema: 2, metric: 'app_version', bins: {'987.65.42': 1}},
    {schema: 2, metric: 'pace', activity: 'cycling', bins: {'4:40-4:49/km': 1}}]) {
    const response = await post(report);
    assert.equal(response.status, 400);
    assert.equal(await response.text(), '');
  }
  assert.equal((await post(null, {body: '{'})).status, 400);
  assert.equal((await post(sample, {body: ' '.repeat(4097)})).status, 413);
  assert.equal((await post(sample, {headers: {'content-type':'text/plain'}})).status, 415);
  assert.equal(await db.prepare('SELECT COUNT(*) FROM review_days').first('COUNT(*)'), 0);
  assert.equal(await db.prepare('SELECT COUNT(*) FROM counters').first('COUNT(*)'), 0);
});

test('concurrent increments combine and a database failure rolls back the entire histogram', async t => {
  const {post, db} = await setup(t);
  const results = await Promise.all(Array.from({length: 10}, () => post(sample)));
  assert.ok(results.every(r => r.status === 204));
  const rows = async () => (await db.prepare('SELECT count FROM daily_bins ORDER BY bin').all()).results.map(r => r.count);
  assert.deepEqual(await rows(), [20, 10]);
  await db.prepare("CREATE TRIGGER fail BEFORE UPDATE ON daily_bins WHEN NEW.bin='6km' BEGIN SELECT RAISE(ABORT,'test failure'); END").run();
  const failed = await post(sample);
  assert.equal(failed.status, 503);
  assert.equal(await failed.text(), '');
  assert.equal(await db.prepare('SELECT reports FROM review_days').first('reports'), 10);
  assert.deepEqual(await rows(), [20, 10]);
});

test('private reads require a valid secret and one known metric', async t => {
  const {send, read} = await setup(t);
  assert.deepEqual(await (await send('/health')).json(), {ok:true});
  assert.equal((await send('/v1/report')).status, 405);
  assert.equal((await send('/v1/report?x=y', {method:'POST'})).status, 400);
  assert.equal((await send('/v1/stats?metric=pace')).status, 401);
  assert.equal((await send('/v1/stats?metric=pace', {headers:{authorization:'Bearer '+token.replace('test','fake')}})).status, 401);
  assert.equal((await read('invalid')).status, 400);
  assert.equal((await read('pace&metric=speed')).status, 400);
  assert.equal((await send('/dashboard')).status, 404);
});

test('collection switch and missing secret fail closed', async t => {
  const {post, read} = await setup(t, {COLLECTION_ENABLED:'false', STATS_TOKEN:''});
  assert.equal((await post(sample)).status, 503);
  assert.equal((await read('pace')).status, 401);
});

test('shared rate limit caps submissions', async t => {
  const {post} = await setup(t, {}, 1);
  assert.equal((await post(sample)).status, 204);
  assert.equal((await post(sample)).status, 429);
});

test('UTC Monday and month boundaries and 24-month retention', async t => {
  const now = Date.UTC(2028, 1, 29);
  assert.equal(oldestMonth(now), '2026-03');
  assert.equal(periodFor('weekly_active', Date.UTC(2027, 0, 3)), '2026-12-28');
  assert.equal(periodFor('weekly_active', Date.UTC(2027, 0, 4)), '2027-01-04');
  assert.equal(periodFor('activity', Date.UTC(2027, 0, 3)), '2027-01');
  const {db} = await setup(t);
  for (const period of ['2026-02', '2026-02-23', '2026-03', '2026-03-02']) {
    await db.prepare("INSERT INTO counters VALUES (?, 'save', '', 'saved', 1)").bind(period).run();
  }
  await prune(db, now);
  assert.deepEqual((await db.prepare('SELECT period FROM counters ORDER BY period').all()).results,
    [{period:'2026-03'}, {period:'2026-03-02'}]);
});

test('pace, distance and duration boundaries follow phone quantisation', () => {
  for (const [metric, activity, bin, accepted] of [
    ['pace','running','4:45-4:54/km',false], ['pace','walking','4:40-4:49/km',false],
    ['pace','walking','29:50-29:59/km',true], ['distance','walking','0.75km',true],
    ['distance','cycling','21km',false], ['moving_duration','cycling','121min',false],
    ['moving_duration','running','480min_plus',true], ['speed','running','12kmh',false]
  ]) assert.equal(validReport({schema:2,metric,activity,bins:{[bin]:1}}),accepted);
});

test('production blocks collection and omits the stats route even with a local token', async t => {
  const prod = JSON.parse(readFileSync('wrangler.production.example.jsonc','utf8'));
  assert.equal(prod.preview_urls, false);
  assert.equal(prod.workers_dev, false);
  assert.equal(prod.observability.enabled, false);
  assert.equal(prod.vars.COLLECTION_ENABLED, 'false');
  assert.equal(prod.vars.LOCAL_STATS_ENABLED, undefined);
  assert.notEqual(prod.d1_databases[0].database_id, config.d1_databases[0].database_id);
  const {db, send, post, read} = await setup(t, {}, 120, prod);
  assert.equal((await send('/health')).status, 200);
  assert.equal((await post(sample)).status, 503);
  assert.equal((await read('pace')).status, 404);
  assert.equal(await db.prepare('SELECT count(*) FROM review_days').first('count(*)'), 0);
  assert.equal(await db.prepare('SELECT count(*) FROM counters').first('count(*)'), 0);
});

test('production cannot enable unsigned collection or stats by toggling flags', async t => {
  const prod = JSON.parse(readFileSync('wrangler.production.example.jsonc'));
  assert.equal(prod.main,'src/production.js');
  const {db,send,post,read} = await setup(t, {
    COLLECTION_ENABLED:'true', LOCAL_STATS_ENABLED:'true', PILOT_ENABLED:'true'
  },120,prod);
  assert.equal((await post(sample)).status,503);
  assert.equal((await read('distance')).status,404);
  assert.equal((await send('/v3/challenge',{method:'POST'})).status,404);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM daily_bins').first('n'),0);
});

test('phone delivery bins exactly match the Worker vocabulary', async () => {
  const {phoneBins} = await import('../src/validation.js');
  const version = JSON.parse(readFileSync('../package.json')).version;
  assert.ok(phoneBins()['app_version/'].includes(version),
    'Add the new release version to validation.js and regenerate the phone vocabulary');
  assert.deepEqual(JSON.parse(readFileSync('../src/pkjs/telemetry_bins.json')), phoneBins(),
    'Run node tools/build_telemetry_bins.mjs after changing the schema');
});

test('synthetic phone delivery reaches the isolated Worker once per delta', async t => {
  const {default: Delivery} = await import('../../src/pkjs/telemetry_delivery.js');
  const {send, db} = await setup(t);
  const timers = new Set();
  let pending;
  const delivery = Delivery.createDelivery({
    enabled:true, canSend:() => true,
    transport(body, permitted, finish) {
      assert.ok(permitted());
      pending = send('/v1/report', {method:'POST', headers:{'content-type':'application/json'}, body})
        .then(response => {
          assert.equal(response.status, 204);
          finish(response.status);
        });
      return {abort() {}};
    },
    setTimeoutFn(fn) { timers.add(fn); return fn; },
    clearTimeoutFn(fn) { timers.delete(fn); }
  });
  for (const row of examples) {
    for (const [bin, n] of Object.entries(row.bins)) {
      for (let i=0; i<n; i++) delivery.increment(row.metric, bin, row.activity);
    }
  }
  let sent = 0;
  while (timers.size) {
    assert.equal(timers.size, 1);
    const [tick] = timers;
    timers.delete(tick);
    pending = null;
    tick();
    assert.ok(pending);
    await pending;
    assert.ok(++sent <= examples.length);
  }
  assert.equal(sent, examples.length);
  await prune(db, Date.now()+2*86400000);
  const {results} = await db.prepare('SELECT metric, activity, bin, count FROM accepted_counters').all();
  const expected = examples.flatMap(row => Object.entries(row.bins).map(([bin,count]) =>
    ({metric:row.metric, activity:row.activity || '', bin, count})));
  assert.deepEqual(new Set(results), new Set(expected));
});


test('daily review is reversible, preserves neighbouring counts and rolls up exactly once', async t => {
  const {db} = await setup(t);
  const first = Date.UTC(2025, 0, 4);
  const day = 86400000;
  const run = (cmd, label) => db.prepare(reviewQuery(cmd,label)).all();
  const totals = async () => (await stats(db,'distance',first+35*day)).rows.map(r=>r.count);
  await db.prepare("INSERT INTO counters VALUES ('2025-01','distance','running','5km',9)").run();
  await increment(db,sample,first);
  await increment(db,sample,first+day);
  await prune(db,first+day);
  assert.deepEqual(await totals(), [9]);
  await prune(db,first+2*day);
  assert.deepEqual(await totals(), [11,1]);
  await prune(db,first+3*day);
  assert.deepEqual(await totals(), [13,2]);
  await run('quarantine','2025-01-04');
  assert.deepEqual(await totals(), [11,1]);
  await run('accept','2025-01-04');
  assert.deepEqual(await totals(), [13,2]);
  await run('quarantine','2025-01-05');
  await run('exclude','2025-01');
  assert.deepEqual(await totals(), []);
  await prune(db,first+35*day);
  await prune(db,first+35*day);
  assert.deepEqual(await totals(), []);
  await run('restore','2025-01');
  assert.deepEqual(await totals(), [11,1]);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM daily_bins').first('n'),0);
  assert.deepEqual((await run('list')).results.map(r=>r.status),['omitted']);
  await prune(db,Date.UTC(2027,0,1));
  assert.deepEqual((await run('list')).results,[]);
});

test('volume and bin alarms hold the entire day until reviewed', async t => {
  const {db} = await setup(t);
  const time = Date.UTC(2025,0,6);
  for (let i=0; i<4; i++) await increment(db,{...sample,bins:{'5km':64}},time);
  await db.prepare("INSERT INTO review_days(day,reports,units) VALUES ('2025-01-07',?,?),('2025-01-08',100,?)")
    .bind(limits.reports,limits.reports,limits.units).run();
  for (let i=1; i<=2; i++) await increment(db,sample,time+i*86400000);
  await prune(db,time+5*86400000);
  const review = async () => (await db.prepare(reviewQuery('list')).all()).results;
  assert.deepEqual((await review()).map(r=>r.status),Array(3).fill('quarantined'));
  assert.deepEqual((await stats(db,'distance',time)).rows,[]);
  await db.prepare(reviewQuery('accept','2025-01-06')).all();
  await prune(db,time+6*86400000);
  assert.equal((await stats(db,'distance',time)).rows[0].count,256);
});

test('manual review rejects invalid input and cannot publish an open day', async t => {
  const {db} = await setup(t);
  const today = new Date().toISOString().slice(0,10);
  await increment(db,sample,Date.now());
  assert.deepEqual((await db.prepare(reviewQuery('accept',today)).all()).results,[]);
  for (const label of ['2025-02-30','2025-01-07','2025-13',"2025-01'"]) {
    assert.throws(()=>reviewQuery('exclude',label));
  }
  assert.throws(()=>reviewQuery('approve','2025-01-01'));
  await db.prepare(reviewQuery('exclude','2025-01-06')).run();
  assert.equal(await db.prepare('SELECT period FROM excluded_periods').first('period'),'2025-01-06');
});

test('failed rollup preserves staging and weekly exclusion leaves monthly counts intact', async t => {
  const {db} = await setup(t);
  const day = Date.UTC(2025, 0, 8);
  const later = day + 35*86400000;
  await increment(db,{metric:'weekly_active',bins:{active:1}},day);
  await increment(db,{metric:'monthly_active',bins:{active:1}},day);
  await prune(db,day + 2*86400000);
  await db.prepare("CREATE TRIGGER fail BEFORE DELETE ON review_days BEGIN SELECT RAISE(ABORT,'test'); END").run();
  await assert.rejects(prune(db,later));
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM counters').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM daily_bins').first('n'),2);
  await db.prepare('DROP TRIGGER fail').run();
  await prune(db,later);
  await db.prepare(reviewQuery('exclude','2025-01-06')).run();
  assert.deepEqual((await stats(db,'weekly_active',later)).rows,[]);
  assert.equal((await stats(db,'monthly_active',later)).rows[0].count,1);
  await db.prepare(reviewQuery('restore','2025-01-06')).run();
  assert.equal((await stats(db,'weekly_active',later)).rows[0].count,1);
});

test('production requires signed schema 4 and counts a retry once', async t => {
  const {randomBytes,createHmac}=await import('node:crypto');
  const {examples}=await import('../pilot/batches.mjs');
  const prod=JSON.parse(readFileSync('wrangler.production.example.jsonc'));
  const hex=n=>randomBytes(n).toString('hex');
  const host='example-stats.fixture.workers.dev',challenge='/'+hex(12),report='/'+hex(12);
  const cohort='rel-'+hex(12),reportKey=hex(32),credential=hex(32),expiresAt=Date.now()+600000;
  const {send,db,worker}=await setup(t,{
    COLLECTION_ENABLED:'true',ISSUER_KEY:hex(32),DELIVERY_ROUTES:JSON.stringify({host,challenge,report}),
    RELEASES:JSON.stringify({[cohort]:{credential,reportKey,scope:'batch',enabled:true,expiresAt}}),
    EXPIRES_AT_MS:String(expiresAt)
  },120,prod,'https://'+host);
  const headers={'X-Pacelet-Release':cohort,Authorization:'Bearer '+credential};
  async function submit(data) {
    const body=JSON.stringify(data);
    const response=await send(challenge,{method:'POST',headers});
    assert.equal(response.status,200);
    assert.equal(response.headers.has('X-Pacelet-Pilot'),false);
    const nonce=await response.text();
    const mac=createHmac('sha256',Buffer.from(reportKey,'hex'))
      .update(['pacelet-v3',host,'POST',report,nonce,body].join('\n')).digest('hex');
    return (await send(report,{method:'POST',headers:{...headers,'Content-Type':'application/json',
      'X-Pacelet-Challenge':nonce,'X-Pacelet-MAC':mac},body})).status;
  }
  const old=examples().running;
  assert.equal(await submit(old),400);
  const data={...old,schema:4,submission:hex(16)};
  assert.equal(await submit(data),204);
  assert.equal(await submit(data),204);
  assert.equal(await db.prepare('SELECT reports FROM batch_budget').first('reports'),1);
  const w=await worker.getWorker();
  await w.scheduled({scheduledTime:Date.now()+9*86400000,cron:'*/5 * * * *'});
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM batch_receipts').first('n'),0);
});

test('only reviewed non-sparse totals survive the rolling window, with revocation and exclusion',async t=>{
  const {db}=await setup(t);
  const current=new Date();
  const time=Date.UTC(current.getUTCFullYear(),current.getUTCMonth()-6,1);
  const month=periodFor('activity',time);
  const week=periodFor('weekly_active',time+7*86400000);
  const later=time+1000*86400000;
  const review=(cmd,label)=>db.prepare(reviewQuery(cmd,label)).all().then(q=>q.results);
  const add=(period,metric,bin,n)=>db.prepare('INSERT INTO counters VALUES (?,?,?,?,?)')
    .bind(period,metric,'',bin,n).run();
  await add(month,'activity','walking',4);
  assert.deepEqual(await review('retain',month),[]);
  await add(month,'activity','running',5);
  await add(week,'weekly_active','active',7);
  await add(periodFor('activity',time-40*86400000),'activity','cycling',100);
  const open=periodFor('activity',Date.now());
  await add(open,'activity','running',40);
  assert.deepEqual(await review('retain',open),[]);
  await increment(db,sample,time);
  assert.deepEqual(await review('retain',month),[]);
  await prune(db,time+40*86400000);
  for (const label of [month,week]) assert.deepEqual(await review('retain',label),[{period:label}]);
  assert.equal((await review('retention')).filter(r=>r.approved).length,2);
  const reads=async metric=>(await stats(db,metric,later)).rows.map(r=>r.count);
  assert.deepEqual(await reads('activity'),[5]);
  await prune(db,later);
  await prune(db,later);
  assert.deepEqual(await reads('activity'),[5]);
  assert.deepEqual(await reads('weekly_active'),[7]);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM counters').first('n'),2);
  await review('forget',month);
  await review('exclude',week);
  await prune(db,later);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM counters').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM retained_periods').first('n'),0);
});
