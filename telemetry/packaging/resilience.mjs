// Serialised and run in each desktop JS engine. All I/O uses the fake phone
// bridge in engines.mjs, including Strava. Never print requests or credentials.
export function resilience(exercise,source) {
  let count=0;
  function check(value,detail){if(!value)throw Error(detail);}
  function launch(options={}) {
    const phone=exercise(source,'session',options);
    check(!phone.calls.length,'startup request');
    phone.send({SHARING_CHOICE:2});
    return phone;
  }
  function reply(xhr,status,responseText='',responseURL=xhr.url){
    Object.assign(xhr,{status,responseText,responseURL}).onload();
  }
  function nonce(xhr){
    return xhr.headers['X-Pacelet-Release']+'.12345678.'+'0'.repeat(32)+'.'+'1'.repeat(64);
  }
  const challenge=xhr=>reply(xhr,200,nonce(xhr));
  const start=phone=>{
    const saved=phone.save();
    check(saved.type==='running' && saved.points.length>1,'recording lost');
    check(phone.tick(),'missing save timer');
  };
  for(const stage of ['challenge','report']){
    const failures=['offline','timeout','abort','silent',429,500,503,401,403,302,'redirect'];
    if(stage==='challenge')failures.push('invalid','wrong release',204);
    else failures.push(409,400);
    for(const failure of failures){
      const label=stage+' '+failure;
      const phone=launch();
      start(phone);
      const {calls,tick}=phone;
      if(stage==='report')challenge(calls[0]);
      const sent=stage==='report'?2:1;
      check(calls.length===sent,label+' initial calls');
      const xhr=calls[sent-1];
      check(xhr.timeout===8000,label+' bridge timeout');
      if(failure==='silent'){
        check(tick(10000) && xhr.aborted,label+' watchdog');
      } else if(failure==='offline')xhr.onerror();
      else if(failure==='abort')xhr.onabort();
      else if(failure==='timeout')xhr.ontimeout();
      else if(failure==='redirect')reply(xhr,stage==='challenge'?200:204,nonce(xhr),'https://elsewhere.invalid/');
      else if(failure==='wrong release')reply(xhr,200,nonce(xhr).replace(/^dev-/,'old-'));
      else if(failure==='invalid')reply(xhr,200,'invalid');
      else reply(xhr,failure);
      // Late and duplicate callbacks must not restart a failed exchange.
      challenge(calls[0]);
      xhr.onerror();
      check(calls.length===sent && !tick(10000),label+' stale callback');
      const previous=JSON.parse(phone.storage.get('paceletUsageChoice')).submissions[0];
      check(previous.status==='pending',label+' pending record lost');
      const saved=phone.save(2);
      check(saved.type==='cycling' && saved.points.length>1,label+' next save');
      check(!tick(),label+' missing backoff');
      if([401,403,302,'redirect','invalid','wrong release'].includes(failure)){
        check(!phone.timers.size && calls.length===sent,label+' failed to suspend');
      } else {
        check(tick(60000) && calls.length===sent+1,label+' backoff');
        challenge(calls[sent]);
        const next=calls[sent+1];
        check(JSON.parse(next.body).counters.some(c=>c.metric==='activity' && c.bin==='cycling'),
          label+' replayed old batch');
        reply(next,204);
        check(tick() && calls.length===sent+3,label+' missing retry');
        challenge(calls[sent+2]);
        check(calls[sent+3].body===previous.body,label+' changed payload');
        reply(calls[sent+3],204);
        check(!phone.timers.size && calls.length===sent+4,label+' leftover work');
        check(JSON.parse(phone.storage.get('paceletUsageChoice')).submissions.every(
          e=>e.status==='submitted' && !e.body),label+' failed to drop payload');
      }
      count++;
    }
  }

  const unavailable=launch({failXHR:true});
  start(unavailable);
  check(unavailable.tick(60000) && !unavailable.calls.length && !unavailable.timers.size,'throwing bridge');
  count++;

  for(const stage of ['queued','challenge','report','backoff']){
    const phone=launch();
    phone.save();
    if(stage!=='queued')phone.tick();
    if(stage==='report')challenge(phone.calls[0]);
    if(stage==='backoff')phone.calls[0].onerror();
    const restarted=exercise(source,'session',{storage:new Map(phone.storage),nowMs:phone.nowMs()});
    check(!restarted.calls.length && !restarted.timers.size,'restart replayed '+stage);
    check(restarted.storage.has('pebbleTrackerActivities'),'lost save on restart');
    check(JSON.parse(restarted.storage.get('paceletUsageChoice')).submissions[0].status==='pending',
      'restart lost pending payload');
    phone.withdraw();
    check(!phone.timers.size && phone.storage.get('paceletUsageChoice')==='1','off during '+stage);
    if(stage==='challenge'||stage==='report'){
      const last=phone.calls[phone.calls.length-1];
      check(last.aborted,'withdrawal failed to abort '+stage);
      challenge(last);
      check(phone.calls.length===(stage==='report'?2:1),'late callback after withdrawal');
    }
    count++;
  }

  // Force more saves than the volatile queue can retain while the first
  // request hangs. Only telemetry may be dropped. Drain in FIFO order.
  const busy=launch();
  start(busy);
  for(const type of [0,1,2,0,2,2,2])busy.save(type);
  const history=JSON.parse(busy.storage.get('pebbleTrackerActivities'));
  check(history.length===8 && history.every(a=>a.points.length>1),'backlog lost workouts');
  check(busy.calls.length===1 && busy.tick(10000),'overlapping telemetry requests');
  for(const [i,sport] of ['walking','running','cycling','walking'].entries()){
    check(busy.tick(i===0?60000:0),'backlog failed to resume');
    challenge(busy.calls[1+i*2]);
    const next=busy.calls[2+i*2];
    check(JSON.parse(next.body).counters.some(c=>c.metric==='activity' && c.bin===sport),'queue order');
    reply(next,204);
  }
  check(busy.calls.length===9 && !busy.timers.size,'queue exceeded four waiting batches');
  count++;

  // A lost storage read cannot be treated as permission at either handoff.
  for(const stage of ['queued','challenge']){
    const phone=launch();
    phone.save();
    if(stage==='challenge')phone.tick();
    const get=phone.storage.get.bind(phone.storage);
    phone.storage.get=k=>{
      if(k==='paceletUsageChoice')throw Error('storage unavailable');
      return get(k);
    };
    if(stage==='queued')phone.tick();
    else challenge(phone.calls[0]);
    check(phone.calls.length===(stage==='queued'?0:1) && !phone.timers.size,'permission read failure');
    check(JSON.parse(get('pebbleTrackerActivities')).length===1,'storage failure damaged workout');
    count++;
  }

  // Save while Strava and telemetry overlap. Both use the same XHR constructor.
  const storage=new Map([['pebbleTrackerSettings',JSON.stringify({
    stravaEnabled:true,stravaAutoUpload:true,stravaClientId:'42',stravaClientSecret:'fixture-only',
    stravaRefreshToken:'fake-refresh',stravaAccessToken:'fake-access',
    stravaExpiresAt:9999999999,stravaScope:'activity:write'
  })]]);
  const phone=launch({storage});
  const saved=phone.save();
  const upload=phone.calls[0];
  check(saved.stravaStatus==='uploading' && upload.method==='POST' &&
    upload.headers.Authorization==='Bearer fake-access' && !upload.headers['X-Pacelet-Release'] &&
    upload.body.includes('TrainingCenterDatabase'),'Strava upload missing or mixed headers');
  phone.send({FINISH_ACTIVITY:1,ACTIVITY_ID:saved.id});
  check(phone.calls.length===1 && phone.tick(),'duplicate finish or missing timer');
  challenge(phone.calls[1]);
  const report=phone.calls[2];
  check(!report.body.includes('fake-') && !report.body.includes(saved.id) &&
    !report.body.includes('TrainingCenterDatabase') && report.headers.Authorization!==upload.headers.Authorization,
    'mixed telemetry and Strava content');
  phone.send({EXPORT_HISTORY_TCX:1,HISTORY_SELECTED_INDEX:0});
  const html=phone.open();
  const output={addEventListener(){}};
  const document={getElementById:()=>output};
  eval(html.split('<script>')[1].split('</script>')[0]);
  check(output.value.includes('<Trackpoint>') && output.value.includes('LatitudeDegrees'),'TCX failed');
  reply(upload,201,'{"id":42}');
  check(phone.tick(5000),'Strava poll missing');
  const poll=phone.calls[3];
  check(poll.method==='GET' && poll.headers.Authorization==='Bearer fake-access','Strava poll changed');
  check(phone.tick(10000) && report.aborted && !poll.aborted,'timeout cancelled Strava');
  reply(poll,200,'{"activity_id":123}');
  const final=JSON.parse(storage.get('pebbleTrackerActivities'))[0];
  check(final.stravaStatus==='uploaded' && final.id===saved.id && final.points.length===saved.points.length,
    'Strava or track lost after timeout');
  check(phone.tick(60000) && phone.calls.length===5,'Strava success did not retry');
  challenge(phone.calls[4]);
  check(phone.calls[5].body===report.body,'Strava retry changed the stats');
  reply(phone.calls[5],204);
  check(!phone.timers.size,'unexpected second Strava retry');
  count++;
  // Explicit watch history upload after a lost report and phone restart.
  const settings=JSON.parse(storage.get('pebbleTrackerSettings'));
  settings.stravaAutoUpload=false;
  const manualStore=new Map([['pebbleTrackerSettings',JSON.stringify(settings)]]);
  const initial=launch({storage:manualStore});
  start(initial);
  challenge(initial.calls[0]);
  initial.calls[1].onerror();
  const manual=exercise(source,'session',{storage:manualStore,nowMs:initial.nowMs()+60000});
  check(!manual.calls.length && !manual.tick(),'restart sent pending stats');
  manual.send({RETRY_HISTORY_STRAVA:1,HISTORY_SELECTED_INDEX:0});
  check(manual.calls.length===1 && manual.calls[0].body.includes('TrainingCenterDatabase'),
    'history retry did not upload');
  reply(manual.calls[0],201,'{"id":43}');
  check(manual.tick(5000) && !manual.tick(),'retry before successful upload');
  reply(manual.calls[1],200,'{"activity_id":124}');
  check(manual.tick(),'manual upload did not wake outbox');
  challenge(manual.calls[2]);
  check(manual.calls[3].body===initial.calls[1].body,'manual upload changed pending report');
  reply(manual.calls[3],204);
  check(!manual.timers.size && !manual.tick(),'manual upload sent twice');
  count++;
  return count;
}
