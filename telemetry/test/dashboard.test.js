import assert from 'node:assert/strict';
import test from 'node:test';
import { generate } from '../dashboard/demo.js';
import { validCell } from '../src/batch.js';
import { validReport } from '../src/validation.js';
import { periodFor } from '../src/counters.js';

test('dashboard sample uses accepted bins and reconciles exercise totals', () => {
  const data = generate();
  for (const [metric, periods] of Object.entries(data)) {
    for (const [period, groups] of Object.entries(periods)) {
      assert.equal(periodFor(metric, Date.parse(period)), period);
      for (const [activity, bins] of Object.entries(groups)) {
        for (const [bin, count] of Object.entries(bins)) {
          const sample = {schema: 2, metric, bins: {[bin]: 1}};
          if (activity) sample.activity = activity;
          assert.ok(validReport(sample) || validCell(metric,activity,bin), JSON.stringify(sample));
          assert.ok(Number.isSafeInteger(count) && count > 0);
        }
      }
    }
  }
  assert.equal(Object.keys(data.activity).length, 24);
  for (const [month, groups] of Object.entries(data.activity)) {
    for (const [sport, count] of Object.entries(groups[''])) {
      for (const metric of ['distance', sport === 'cycling' ? 'speed' : 'pace']) {
        const values = Object.values(data[metric][month][sport]);
        assert.equal(values.reduce((sum, n) => sum + n, 0), count, month+' '+sport+' '+metric);
      }
    }
  }
});

test('only paired cells are suppressed before export, including current accepted periods',async()=>{
  const {visible}=await import('../dashboard/privacy.js');
  const now=Date.UTC(2026,0,30);
  for (const metric of ['distance_pace','distance_speed','sport_weekday']) {
    assert.equal(visible({metric,period:'2026-01',count:4},now),false);
    assert.equal(visible({metric,period:'2026-01',count:5},now),true);
  }
  assert.equal(visible({metric:'distance',period:'2026-01',count:1},now),true);
  assert.equal(visible({metric:'weekly_active',period:'2026-01-26',count:1},now),true);
  assert.equal(visible({metric:'distance',period:'2026-02',count:100},now),false);
  assert.equal(validCell('distance_speed','running','5km|20kmh'),false);
  assert.equal(validCell('distance_pace','running','5km|4:40-4:49/km|mon'),false);
});
