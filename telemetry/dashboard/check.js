import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';

mkdirSync('.wrangler/check', {recursive:true});
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless:true
});
try {
  const page=await browser.newPage({viewport:{width:1360,height:960},offline:true});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(req.url().startsWith('http'))errors.push(req.url());});
  page.setDefaultTimeout(4000);
  await page.goto(pathToFileURL(resolve('pacelet-dashboard.html')).href);
  const shot=name=>page.screenshot({path:'.wrangler/check/'+name+'.png',fullPage:true});
  const click=selector=>page.locator(selector).first().click();
  await shot('desktop');
  console.log(await page.locator('.cards').innerText());
  await click('[data-trend="Total"]');
  await click('#period');
  await click('[data-months="3"]');
  assert.equal(await page.locator('.chart rect[data-tip]').count(),3);
  await click('#period');
  await page.selectOption('#from',{label:'Apr 2026'});
  await page.selectOption('#to',{label:'Sept 2026'});
  await click('#apply');
  assert.equal(await page.locator('.chart rect[data-tip]').count(),6);
  const download=page.waitForEvent('download');
  await click('#csv');
  const csv=readFileSync(await (await download).path(),'utf8').split('\r\n').slice(1);
  assert.ok(csv.length>0 && csv.every(r=>/^"synthetic","2026-0[4-9]/.test(r)));
  const sum=csv.filter(r=>r.includes(',"activity",')).reduce((n,row)=>n+Number(row.split('"').at(-2)),0);
  assert.equal(+((await page.locator('.kpi strong').first().innerText()).replaceAll(',','')),sum);
  await click('[data-open="pace"]');
  assert.ok(await page.locator('.heat td:not(.blank)').count()>0);
  assert.ok((await page.locator('.heat td:not(.blank)').allInnerTexts()).every(n=>Number(n.replaceAll(',',''))>=5));
  await page.locator('.matrix').screenshot({path:'.wrangler/check/heatmap.png'});
  if(await page.locator('[data-cells]').count()){
    await click('[data-cells]');
    assert.equal(await page.locator('[data-cells]').getAttribute('aria-pressed'),'true');
    await click('[data-cells]');
  }
  await shot('exercise');
  await click('[data-peak]');
  assert.equal(await page.locator('.bar:focus').count(),1);
  assert.ok((await page.locator('#content').innerText()).includes('4:40–4:49/km'));
  for(const sport of ['walking','cycling','running']){
    await click('[data-sport="'+sport+'"]');
    for(const res of ['Overview','Standard','Detailed'])await click('[data-resolution="'+res+'"]');
    assert.ok((await page.locator('#content').innerText()).includes(sport==='cycling'?'Average speed':'Average pace'));
  }
  await click('#help');
  await page.keyboard.press('Escape');
  await click('#period');
  await click('[data-months="12"]');
  for(const width of [1360,390,320]){
    await page.setViewportSize({width,height:850});
    for(const tab of ['Overview','Activities','Engagement','Reliability','Features']){
      await click('[data-page="'+tab+'"]');
      assert.equal(await page.locator('h1').innerText(),tab);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+tab);
      if(tab==='Reliability'){
        const summary=await page.locator('#content').innerText();
        assert.ok(summary.includes('decisions per 100 saved workouts') && summary.includes('Saved directly'));
      }
      if(tab==='Engagement')assert.equal(await page.locator('.heat tbody tr').count(),3);
      if(width===390 && tab==='Overview')await shot('mobile');
    }
  }
  // Add an older reviewed period to a disposable copy of the offline demo.
  const older=await browser.newPage({viewport:{width:1360,height:960},offline:true});
  older.on('pageerror',err=>errors.push(err.message));
  await older.setContent(readFileSync('pacelet-dashboard.html','utf8')
    .replace('const present =', 'data.activity["2023-01"]={"":{"running":72}}; const present ='));
  await older.click('#period');
  assert.equal(await older.locator('#from option').first().innerText(),'Jan 2023');
  assert.equal(await older.locator('#from option:checked').innerText(),'Jan 2026');
  await older.selectOption('#from','0');
  await older.selectOption('#to','0');
  await older.click('#apply');
  assert.equal(await older.locator('.kpi strong').first().innerText(),'72');
  const historical=older.waitForEvent('download');
  await older.click('#csv');
  assert.ok(readFileSync(await (await historical).path(),'utf8').includes('"2023-01"'));
  await older.close();
  assert.deepEqual(errors,[]);
  console.log('All five views, three widths, filters, CSV totals and offline loading passed');
} finally { await browser.close(); }
