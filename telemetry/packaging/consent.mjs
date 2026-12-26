// Inspect only the isolated preview. Never load user settings or make requests.
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright-core';

const require=createRequire(resolve('package.json'));
assert.equal(require('./package.json').pebble.uuid,'6038A669-EDA3-429E-BF33-0398BCCC0659');
const {buildConfigHtml,parseResponse}=require('./src/pkjs/config_page.js');
const html=buildConfigHtml({},[],'',0);
assert.ok(!html.includes('Local preview only'));
// Exercise the actual generated handler without navigating to pebblejs://.
for(const [initial,selection] of [[0,0],[0,1],[0,2],[1,2],[2,2],[2,1],[0,3],[2,3]]){
  let submit;
  const document={getElementById(id){
    if(id==='settings')return {addEventListener(type,fn){submit=fn;}};
    return {value:id==='usageChoice'?String(selection):'',checked:false};
  }};
  const form=buildConfigHtml({},[],'',initial);
  runInNewContext(form.split('<script>')[1].split('</script>')[0],{document});
  submit({preventDefault(){}});
  const result=parseResponse(document.location);
  assert.equal(result.sharingChoice,initial===selection?undefined:selection);
  assert.equal(result.usageChoice,undefined);
}
console.log('Sharing settings only submit an explicit change under the new key.');
// Intercept copying locally so tests never touch the system clipboard.
const summary='Pacelet test\n1. pending\nDelivery result 503';
const diagnosticPage=buildConfigHtml({stravaClientSecret:'private-fixture'},[],'',2,false,
  {enabled:false,text:summary});
for(const copyAllowed of [true,false]){
  let submit,selected,copied;
  const fields={
    settings:{addEventListener(event,fn){submit=fn;}},
    usageChoice:{value:'2'},localDiagnostics:{checked:true},copyDiagnostics:{},
    diagnostics:{focus(){},select(){selected=summary;}}
  };
  const document={getElementById:id=>fields[id]||{value:'',checked:false},
    execCommand(cmd){assert.equal(cmd,'copy');if(!copyAllowed)throw Error();copied=selected;return true;}};
  runInNewContext(diagnosticPage.split('<script>')[1].split('</script>')[0],{document});
  fields.copyDiagnostics.onclick();
  assert.equal(selected,summary);
  assert.equal(copied,copyAllowed?summary:undefined);
  assert.equal(document.location,undefined);
  submit({preventDefault(){}});
  const saved=parseResponse(document.location);
  assert.equal(saved.localDiagnostics,true);
  assert.equal(saved.sharingChoice,undefined);
  assert.ok(!JSON.stringify(saved).includes('pending'));
}
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
try {
  const page=await browser.newPage({javaScriptEnabled:false,offline:true});
  for(const width of [320,390]){
    await page.setViewportSize({width,height:850});
    await page.setContent(diagnosticPage);
    assert.equal(await page.locator('#diagnostics').inputValue(),summary);
    assert.equal(await page.locator('#localDiagnostics').isChecked(),false);
    await page.locator('details').filter({has:page.locator('#diagnostics')}).locator('summary').click();
    assert.ok(await page.locator('#diagnostics').isVisible());
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
    await page.setContent(html);
    assert.equal(await page.locator('#usageChoice').inputValue(),'0');
    const section=page.locator('fieldset').first();
    if(width===390)await section.screenshot({path:resolve(process.argv[2],'phone.png')});
    await section.locator('summary').click();
    const policy=await section.innerText();
    for(const phrase of ['Cloudflare','IP address','10-second','Off','heart rate','coordinates','seven days','random code','successful Strava upload',
      'Contact Developer','GitHub Issues are public.']){
      assert.ok(policy.includes(phrase),phrase);
    }
    assert.ok(await section.evaluate(el=>el.scrollWidth<=el.clientWidth));
    if(width===390)await section.screenshot({path:resolve(process.argv[2],'phone-policy.png')});
  }
} finally { await browser.close(); }
