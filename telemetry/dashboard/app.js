'use strict';
const $ = selector => document.querySelector(selector);
const fmt = n => n.toLocaleString('en-GB', {maximumFractionDigits:1});
const percent = (n,d) => d ? 100*n/d : null;
const sports = ['running','walking','cycling'];
const colours = ['#008362','#eda632','#697ad1','#ba6854'];
const pages = ['Overview','Activities','Engagement','Reliability','Features'];
const cap = s => s[0].toUpperCase()+s.slice(1);
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const svg = path => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>';
const glyphs = ['M2 12h5l3-9 4 18 3-9h5','M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4q6 3 0 7M18 15q4 1 4 6','M4 20v-7M11 20V4M18 20V9','M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0'];
const dateLabel = m => new Date(m+'-01T00:00:00Z').toLocaleString('en-GB',{month:'short',year:'numeric',timeZone:'UTC'});
const monthOffset = (m,n) => new Date(Date.UTC(+m.slice(0,4),+m.slice(5)-1+n,1)).toISOString().slice(0,7);
const present = Object.values(data).flatMap(table=>Object.keys(table).map(p=>p.slice(0,7))).sort();
const last = present.at(-1) || new Date().toISOString().slice(0,7);
const ordinal = m => Number(m.slice(0,4))*12 + Number(m.slice(5));
const span = Math.max(24,ordinal(last)-ordinal(present[0] || last)+1);
const months = Array.from({length:span},(_,i)=>monthOffset(last,i-span+1));
let page = pages.includes(location.hash.slice(1)) ? location.hash.slice(1) : pages[0];
let start=span-12, end=span-1, sport='running', trend='By sport', resolution='Detailed', selected='Distance';
const range = () => months.slice(start,end+1);
const before = () => start>=range().length ? months.slice(start-range().length,start) : [];
const total = bins => Object.values(bins).reduce((sum,v)=>sum+v,0);
function bins(metric,activity='',dates=range()) {
  const result={};
  for(const [period,table] of Object.entries(data[metric]||{})) {
    if (!dates.includes(period.slice(0,7))) continue;
    for(const [bin,count] of Object.entries(table[activity]||{})) result[bin]=(result[bin]||0)+count;
  }
  return result;
}
function group(b,fn){
  const out={};
  for(const [key,count] of Object.entries(b)){
    const label=fn(key);
    out[label]=(out[label]||0)+count;
  }
  return out;
}
const dot = c => '<span class="dot" style="--color:'+c+'"></span>';
function segment(key,choices,current) {
  return '<div class="segment '+key+'">'+choices.map(s=>'<button data-'+key+'="'+s+'" aria-pressed="'+(s===current)+'" class="'+(s===current?'active':'')+'">'+(icons[s]||'')+cap(s)+'</button>').join('')+'</div>';
}
const empty='<div class="empty">No reports in this period</div>';
function panel(title,description,body,control='',cls=''){
  return '<section class="panel '+cls+'"><div class="heading"><h2>'+title+'</h2>'+control+'</div>'+(description?'<p>'+description+'</p>':'')+body+'</section>';
}
function grid(a,b,wide=false){return '<div class="grid '+(wide?'wide':'')+'">'+a+b+'</div>';}
function line(points){
  return points.map(([x,y],i)=>{
    if(!i)return 'M'+x+' '+y;
    const [px,py]=points[i-1], mid=(px+x)/2;
    return 'C'+mid+' '+py+' '+mid+' '+y+' '+x+' '+y;
  }).join('');
}
function spark(series,i){
  if(series.length<2 || series.some(n=>n==null))return '';
  const min=Math.min(...series), max=Math.max(...series), colour=colours[i];
  const d=line(series.map((v,k)=>[k*100/(series.length-1),36-32*(v-min)/(max-min||1)]));
  return '<svg class="spark" aria-hidden="true" viewBox="-2 0 104 46" preserveAspectRatio="none"><defs><linearGradient id="g'+i+'" x2="0" y2="1"><stop stop-color="'+colour+'" stop-opacity=".22"/><stop offset="1" stop-color="'+colour+'" stop-opacity="0"/></linearGradient></defs><path d="'+d+' V46 H0Z" fill="url(#g'+i+')"/><path d="'+d+'" stroke="'+colour+'" fill="none" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
}
function kpis(){
  function values(dates){
    const count=total(bins('activity','',dates)), active=total(bins('monthly_active','',dates));
    const gps=bins('gps','',dates);
    return [count||null,active?active/dates.filter(m=>data.monthly_active[m]).length:null,active?count/active:null,percent(gps.locked||0,total(gps))];
  }
  const current=values(range()), prev=values(before()), series=range().map(m=>values([m]));
  return '<div class="cards">'+['Saved activities','Avg. active installs','Saves / active install','GPS lock rate'].map((label,i)=>{
    const n=current[i], p=prev[i], delta=n!=null && p ? i===3?n-p:100*(n-p)/p:null;
    const compare=delta==null?'No comparison':'<span class="change '+(delta<0?'negative':'')+'">'+(delta<0?'↓ ':delta>0?'↑ ':'')+fmt(Math.abs(delta))+(i===3?' pp':'%')+'</span> vs prior';
    return '<div class="kpi"><div class="label">'+svg(glyphs[i])+label+'</div><strong>'+(n==null?'—':fmt(n)+(i===3?'%':''))+'</strong>'+spark(series.map(s=>s[i]),i)+'<small>'+compare+'</small></div>';
  }).join('')+'</div>';
}
function tip(s){return ' tabindex="0" aria-label="'+esc(s)+'" data-tip="'+esc(s)+'"';}
function chart(title,labels,sets,columns=false){
  if(!labels.length||!sets.some(s=>s.values.some(Boolean)))return empty;
  const compact=window.innerWidth<610, w=compact?330:650,h=compact?211:232,x0=compact?35:46,right=w-14,y0=h-28;
  const max=Math.max(...sets.flatMap(s=>s.values));
  const unit=10**Math.floor(Math.log10(max/4));
  const step=Math.max(1,Math.ceil(max/4/unit)*unit), top=4*step;
  const span=(right-x0)/(columns?labels.length:Math.max(labels.length-1,1));
  const x=i=>x0+(columns||labels.length===1?i+.5:i)*span;
  const y=v=>y0-(y0-14)*v/top;
  let s='<svg role="group" class="chart" aria-label="'+title+'" viewBox="0 0 '+w+' '+h+'">';
  for(let i=0;i<=4;i++){
    s+='<path d="M'+x0+' '+y(i*step)+'H'+right+'" stroke="#dfe6e1" stroke-dasharray="'+(i?'3 4':'0')+'"/><text text-anchor="end" x="'+(x0-9)+'" y="'+(y(i*step)+4)+'">'+fmt(i*step)+'</text>';
  }
  for(const {values,colour} of sets){
    const points=values.map((v,i)=>[x(i),y(v)]);
    if(!columns){
      const d=line(points);
      if(sets.length===1)s+='<defs><linearGradient id="wash" x2="0" y2="1"><stop stop-color="'+colour+'" stop-opacity=".20"/><stop offset="1" stop-color="'+colour+'" stop-opacity=".015"/></linearGradient></defs><path fill="url(#wash)" d="'+d+' V'+y0+' H'+x(0)+'Z"/>';
      s+='<path d="'+d+'" stroke="'+colour+'" stroke-width="3" stroke-linecap="round" fill="none"/>';
      for(const [cx,cy] of points)s+='<circle cx="'+cx+'" cy="'+cy+'" r="4" fill="white" stroke="'+colour+'" stroke-width="2.5"/>';
    }else{
      const width=Math.min(span*.62,50);
      for(const [i,[cx,cy]] of points.entries())s+='<rect x="'+(cx-width/2)+'" y="'+cy+'" width="'+width+'" height="'+(y0-cy)+'" rx="4" fill="'+(values[i]===max?'#005b43':colour)+'"/>';
    }
  }
  labels.forEach((label,i)=>{
    const info=label+'\n'+sets.map(a=>a.label+'  '+fmt(a.values[i])).join('\n');
    const stride=Math.max(1,Math.ceil(labels.length/(compact?7:12)));
    if(i%stride===0)s+='<text x="'+x(i)+'" y="'+(h-5)+'" text-anchor="middle">'+esc(label.split(' ')[0])+'</text>';
    const a=Math.max(x0-8,x(i)-span/2),b=Math.min(right+8,x(i)+span/2);
    s+='<rect x="'+a+'" y="5" width="'+(b-a)+'" height="'+y0+'" fill="transparent"'+tip(info)+'/>';
  });
  return s+'</svg>';
}
function trendPanel(){
  const monthly=range().map(m=>bins('activity','',[m]));
  const sets=trend==='Total'?[{label:'All activities',values:monthly.map(total),colour:colours[0]}]:
    sports.map((s,i)=>({label:cap(s),values:monthly.map(b=>b[s]||0),colour:colours[i]}));
  const legend='<div class="legend">'+sets.map(s=>'<span class="key">'+dot(s.colour)+s.label+'</span>').join('')+'</div>';
  return panel('Activity trends','Saved activities by month',legend+chart('Monthly activities',range().map(dateLabel),sets),segment('trend',['By sport','Total'],trend));
}
function mix(){
  const b=bins('activity'),n=total(b);
  let offset=0;
  let arcs='',rows='';
  sports.forEach((s,i)=>{
    const count=b[s]||0, fraction=percent(count,n)||0;
    arcs+='<circle cx="60" cy="60" r="51" pathLength="100" stroke="'+colours[i]+'" stroke-width="15" fill="none" stroke-dasharray="'+Math.max(0,fraction-0.6)+' '+(100-Math.max(0,fraction-0.6))+'" stroke-dashoffset="'+(-offset)+'" transform="rotate(-90 60 60)"'+tip(cap(s)+'  '+fmt(count)+' ('+fmt(fraction)+'%)')+'/>';
    offset+=fraction;
    rows+='<div class="row">'+dot(colours[i])+icons[s]+cap(s)+'<b>'+fmt(count)+'</b><small>'+fmt(fraction)+'%</small></div>';
  });
  return panel('Activity mix','',!n?empty:'<div class="ring"><svg viewBox="0 0 120 120">'+arcs+'</svg><div class="middle"><b>'+fmt(n)+'</b><small>activities</small></div></div>'+rows);
}
const names={under_5s:'Under 5 s','5_15s':'5–15 s','15_30s':'15–30 s','30_60s':'30–60 s','60s_plus':'60 s +','15s_plus':'15 s +',laps:'Kilometres',monthly_active:'Active installs',tcx:'TCX',ios:'iOS',key_moments:'Key moments'};
function labelOf(k){
  if(names[k])return names[k];
  const text=k.replace('_plus','+').replace(/^under_/,'Under ').replaceAll('_','–').replace('min',' min').replace('kmh',' km/h').replace(/(\d)km/,'$1 km').replace('-', '–');
  return cap(text);
}
function sorted(b){
  return Object.keys(b).sort((a,b)=>parseFloat(a)-parseFloat(b)||a.localeCompare(b,'en',{numeric:true})).sort((a,b)=>Number(b.startsWith('under_'))-Number(a.startsWith('under_')));
}
function bars(b,keys=sorted(b),colour=colours[0],label=labelOf){
  const n=total(b), max=Math.max(...Object.values(b));
  if(!n)return empty;
  return '<div class="bars">'+keys.map(k=>{
    const v=b[k]||0;
    return '<div class="bar"'+tip(label(k)+' · '+fmt(v)+' ('+fmt(v/n*100)+'%)')+'><span>'+esc(label(k))+'</span><span class="track"><i style="width:'+v/max*100+'%;background:'+colour+'"></i></span><b>'+fmt(v)+'</b></div>';
  }).join('')+'</div>';
}
function ranking(title,metric,description,activity='',colour=colours[0],label=labelOf){
  const b=bins(metric,activity);
  return panel(title,description,bars(b,undefined,colour,label));
}
function popular(title,metric,type){
  const b=bins(metric,type), keys=sorted(b).sort((a,c)=>b[c]-b[a]).slice(0,5);
  return panel(title,'Five most frequent '+type+' bands',bars(b,keys),'<button class="link" data-open="'+metric+'">Explore →</button>');
}
function overview(){
  return kpis()+grid(trendPanel(),mix(),true)+grid(popular('Running distance','distance','running'),popular('Running pace','pace','running'));
}
function distribution(metric){
  const b=bins(metric,sport);
  if(resolution==='Detailed')return b;
  const broad=resolution==='Overview';
  const clock=s=>Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
  return group(b,k=>{
    if(k.startsWith('under_')||k.endsWith('_plus'))return k;
    if(metric==='pace'){
      const [m,s]=k.split('-')[0].split(':').map(Number),step=broad?60:30;
      const low=Math.floor((m*60+s)/step)*step;
      return clock(low)+'–'+clock(low+step-1)+'/km';
    }
    const unit=metric==='speed'?'kmh':metric==='distance'?'km':'min';
    const step=unit==='min'?(broad?30:10):(broad?5:2);
    const low=Math.floor(parseFloat(k)/step)*step;
    return low+'–<'+(low+step)+unit;
  });
}
function heatTable(title,corner,rows,columns,lookup){
  const max=Math.max(0,...rows.flatMap(y=>columns.map(x=>lookup(x,y))));
  if(!max)return empty;
  const header='<thead><tr><th scope="col">'+corner+'</th>'+columns.map(x=>'<th scope="col">'+esc(labelOf(x))+'</th>').join('')+'</tr></thead>';
  const body=rows.map(y=>'<tr><th scope="row">'+esc(labelOf(y))+'</th>'+columns.map(x=>{
    const n=lookup(x,y);
    if(!n)return '<td class="blank">·</td>';
    const strength=Math.ceil(6*Math.sqrt(n/max));
    return '<td class="shade'+strength+'" title="'+esc(labelOf(y)+' · '+labelOf(x)+' · '+fmt(n))+'">'+fmt(n)+'</td>';
  }).join('')+'</tr>').join('');
  return '<div class="heat-scroll" tabindex="0" role="region" aria-label="'+esc(title)+'"><table class="heat">'+header+'<tbody>'+body+'</tbody></table></div>';
}
function heatLegend(){
  return '<span class="heat-key">Fewer '+[1,2,3,4,5,6].map(i=>'<i class="shade'+i+'"></i>').join('')+' More</span>';
}
let allCells=false;
function heatmap(){
  const cycling=sport==='cycling', cells=bins(cycling?'distance_speed':'distance_pace',sport);
  const distances={}, rates={};
  for(const [key,n] of Object.entries(cells)){
    const [km,rate]=key.split('|');
    distances[km]=(distances[km]||0)+n;
    rates[rate]=(rates[rate]||0)+n;
  }
  function popularBins(grouped){
    const keys=sorted(grouped);
    if(allCells)return keys;
    const top=keys.slice().sort((a,b)=>grouped[b]-grouped[a]).slice(0,10);
    return keys.filter(k=>top.includes(k));
  }
  const title='Distance and '+(cycling?'speed':'pace');
  const large=Object.keys(distances).length>10||Object.keys(rates).length>10;
  const toggle=large?'<button data-cells="toggle" aria-pressed="'+allCells+'">'+(allCells?'Most common':'All bands')+'</button>':'';
  const table=heatTable(title,cycling?'Speed':'Pace',popularBins(rates),popularBins(distances),(x,y)=>cells[x+'|'+y]||0);
  const desc=(large&&!allCells?'Up to ten most frequent bands on each axis. ':'')+'Each cell counts '+sport+' activities. Dots indicate no visible count.';
  return panel(title,desc,table,'<div class="heat-tools">'+heatLegend()+toggle+'</div>','matrix');
}
function weekdayMatrix(){
  const groups=Object.fromEntries(sports.map(s=>[s,bins('sport_weekday',s)]));
  return panel('Activity by weekday','Saved activities by UTC weekday. Dots indicate no visible count.',
    heatTable('Activity by weekday','Sport',sports,['mon','tue','wed','thu','fri','sat','sun'],(x,y)=>groups[y][x]||0),heatLegend(),'matrix');
}
function activities(){
  const colour=colours[sports.indexOf(sport)];
  function dist(title,metric){
    const b=distribution(metric), keys=sorted(b), peak=keys.slice().sort((a,c)=>b[c]-b[a])[0];
    const desc=peak?'Most common · '+labelOf(peak)+' ('+fmt(100*b[peak]/total(b))+'%)':'';
    return panel(title,esc(desc),bars(b,keys,colour),keys.length>10?'<button class="link" data-peak="'+keys.indexOf(peak)+'">Show peak ↓</button>':'');
  }
  const pace=sport==='cycling'?dist('Average speed','speed'):dist('Average pace','pace');
  const distance=dist('Distance','distance');
  return '<div class="activity-controls">'+segment('sport',sports,sport)+segment('resolution',['Detailed','Standard','Overview'],resolution)+'</div>'+
    heatmap()+
    grid(...(selected==='pace'?[pace,distance]:[distance,pace]))+
    grid(dist('Moving time','moving_duration'),dist('Elapsed time','elapsed_duration'))+
    grid(ranking('Pauses','pauses','Completed interruptions before finishing',sport,colour),
      ranking('Time paused','paused_percent','Proportion of elapsed time',sport,colour,k=>k+'%'))+
    ranking('Weekly distance','weekly_km','Reported weeks by total distance · '+cap(sport),sport,colour,k=>labelOf(k)+' km')+
    (total(bins('history_activity')) ?
      grid(ranking('Imported workouts','history_activity','Grouped by month received, excluded from live trends'),
        ranking('Imported moving time','history_moving_duration',cap(sport),sport,colour))+
      grid(ranking('Imported distance','history_distance',cap(sport),sport,colour),
        sport==='cycling'?ranking('Imported speed','history_speed','Cycling',sport,colour):
          ranking('Imported pace','history_pace',cap(sport),sport,colour)) : '');
}
document.addEventListener('click', e=>{
  const button=e.target.closest('[data-peak]');
  if(!button)return;
  const row=button.closest('section').querySelectorAll('.bar')[Number(button.dataset.peak)];
  row.scrollIntoView({block:'center'});
  row.focus({preventScroll:true});
});
function engagement(){
  const weeks=Object.entries(data.weekly_active||{}).filter(([date])=>range().includes(date.slice(0,7)));
  const weekly=Object.fromEntries(weeks.map(([date,table])=>[date,total(table[''])]));
  const combination=k=>k.split('_').map(cap).join(' + ');
  const values=range().map(m=>total(bins('monthly_active','',[m])));
  const days=['mon','tue','wed','thu','fri','sat','sun'], weekdays=bins('weekday');
  return weekdayMatrix()+grid(panel('Monthly active installs','At least one saved workout in each month',chart('Active installations',range().map(dateLabel),[{label:'Installs',values,colour:colours[0]}])),
    panel('Days of the week','Activities by UTC save day',bars(weekdays,days,colours[2])))+
    grid(panel('Weekly active installs','Week starting Monday · newest first',bars(weekly,Object.keys(weekly).sort().reverse(),colours[0],k=>k)),
      ranking('Months since first save','months_since_first','Counted once per active month'))+
    grid(ranking('First activity','first_sport','First save after opting in'),ranking('Primary sport','primary_sport','Most frequent sport in each completed active month'))+
    grid(ranking('Sports per month','monthly_sports','Combinations in completed active months','',colours[0],combination),
      ranking('Workouts per day','activities_per_day','Completed active days'))+
    grid(ranking('Workouts per month','monthly_activities','Completed active months'),ranking('Active days per month','monthly_days','Completed active months'))+
    grid(ranking('Active days per week','weekly_days','Completed active weeks'),ranking('Weekly exercise','weekly_minutes','Moving time per active week','',colours[2],k=>labelOf(k)+' min'))+
    grid(ranking('Monthly milestones','monthly_milestone','Months reaching each number of workouts'),ranking('Lifetime milestones','lifetime_milestone','First time reaching each workout count'))+
    grid(ranking('Activity frequency','weekly_activities','Workouts per active week'),ranking('Between workouts','return_days','Days between consecutive saves'))+
    grid(ranking('Consecutive weeks','consecutive_weeks','Streak length when an active week begins'),ranking('Consecutive months','consecutive_months','Streak length when an active month begins'));
}
function reliability(){
  const gps=bins('gps'), sync=bins('strava'), saves=bins('save'), tcx=bins('tcx');
  const recovery=bins('recovery');
  // An offer and its outcome describe the same interruption. Exclude offers
  // from the denominator and keep GPS gaps separate from phone restarts.
  const decisions={resumed:recovery.resumed||0,saved:recovery.saved||0,discarded:recovery.discarded||0};
  const n=total(decisions), count=total(bins('activity'));
  const frequency=count?fmt(100*n/count)+' decisions per 100 saved workouts. ':'';
  const recoverySummary=n?frequency+fmt(percent(decisions.resumed,n))+
    '% resumed. Includes automatic resumes. Discards arrive with a later save.':
    'Resolved interruptions only. Discards arrive with a later save.';
  function rate(title,n,d,desc){
    return '<section class="kpi"><div class="label">'+title+'</div><strong>'+(d?fmt(percent(n||0,d))+'%':'—')+'</strong><small>'+desc+'</small></section>';
  }
  return '<div class="cards">'+rate('GPS lock',gps.locked,total(gps),'All searches')+rate('Saved successfully',saves.saved,total(saves),'Save attempts')+
    rate('Strava success',sync.uploaded,(sync.uploaded||0)+(sync.failed||0),'Resolved uploads')+rate('Exports prepared',tcx.prepared,total(tcx),'TCX requests')+'</div>'+
    grid(panel('Time to GPS lock','Successful searches',bars(bins('gps_lock'),['under_5s','5_15s','15_30s','30_60s','60s_plus'])),ranking('GPS searches','gps','First outcome of each search'))+
    grid(ranking('GPS interruptions','gps_gaps','Gaps per saved workout'),ranking('GPS recoveries','gps_recoveries','Recoveries per saved workout'))+
    grid(ranking('Strava uploads','strava','Status changes and retry requests'),panel('Recording interruptions',recoverySummary,
      bars(decisions,['resumed','saved','discarded'],colours[0],k=>({resumed:'Resumed',saved:'Saved directly',discarded:'Discarded'})[k])))+
    grid(ranking('Reconnections','connection','Connection losses followed by reconnection'),ranking('Saving activities','save','Successes and failed attempts'));
}
function features(){
  const f=bins('feature');
  return grid(panel('Feature use','Route and kilometres count once per workout. Other views count once per session.',bars(f,sorted(f).sort((a,b)=>f[b]-f[a]),colours[0],k=>cap(k.replaceAll('_',' ')))),
    ranking('Motion settings','motion','Participating launches by preference'))+
    grid(ranking('Route view','route_view','Time spent on the route page'),ranking('Kilometres view','laps_view','Time spent on the splits page'))+
    grid(ranking('Phone platform','platform','Recognised platforms at launch'),ranking('App version','app_version','Participating launches by version'))+
    grid(ranking('Strava enabled','strava_enabled','Participating launches by preference'),ranking('TCX exports','tcx','Preparation attempts'))+
    grid(ranking('Strava configured','strava_configured','Launches with credentials configured'),ranking('Auto-upload','strava_auto','Launches with auto-upload enabled'));
}
const sections={Overview:overview, Activities:activities, Engagement:engagement, Reliability:reliability, Features:features};
function render(){
  $('#tip').hidden=true;
  document.title=page+' · Pacelet';
  $('h1').textContent=page;
  $('nav').innerHTML=pages.map(p=>'<button data-page="'+p+'" '+(p===page?'class="active" aria-current="page"':'')+'>'+p+'</button>').join('');
  $('#period').innerHTML=svg('M4 6h16v15H4zM8 3v5m8-5v5M4 11h16')+dateLabel(months[start])+(start===end?'':' – '+dateLabel(months[end]))+'<svg class="arrow" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg>';
  $('#content').innerHTML=present.length ? sections[page]() : panel('No accepted reports yet','This snapshot contains no accepted counters.','');
  const prev=before();
  $('#note').textContent=(demo?'Synthetic preview':remote?'Private D1 snapshot':'Private local snapshot')+' · UTC'+
    (page==='Overview'&&prev.length?' · Compared with '+dateLabel(prev[0])+(prev.length>1?' – '+dateLabel(prev.at(-1)):''):'');
}
function csv(){
  const rows=[['source','period','metric','activity','bin','count']];
  for(const [metric,table] of Object.entries(data)){
    for(const [p,groups] of Object.entries(table)){
      if(!range().includes(p.slice(0,7)))continue;
      for(const [activity,b] of Object.entries(groups)){
        for(const [bin,count] of Object.entries(b))rows.push([demo?'synthetic':remote?'d1':'local',p,metric,activity,bin,count]);
      }
    }
  }
  const file=rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([file],{type:'text/csv;charset=utf-8'}));
  a.download='pacelet-'+(demo?'demo-':'')+months[start]+'-to-'+months[end]+'.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function toggleDates(show){
  $('#range').hidden=!show;
  $('#period').setAttribute('aria-expanded',String(show));
  $('#from').value=start;
  $('#to').value=end;
}
function go(p){
  page=p;
  if(location.hash!=='#'+p)location.hash=p;
  render();
  window.scrollTo(0,0);
  $('nav .active').scrollIntoView({block:'nearest',inline:'nearest'});
}
window.addEventListener('hashchange',()=>{
  const p=location.hash.slice(1);
  if(page!==p)go(pages.includes(p)?p:pages[0]);
});
$('.tag').textContent=demo?'Synthetic data':remote?'D1 snapshot':'Local snapshot';
$('#source').textContent=demo?'This preview uses fictional workouts and installations. No real user statistics are included.':'This private file contains aggregate counts from '+(remote?'Cloudflare D1':'your local Worker')+'. It does not refresh automatically.';
$('#csv').onclick=csv;
$('#help').onclick=$('#explain').onclick=()=>$('dialog').showModal();
$('#close').onclick=()=>$('dialog').close();
$('#from').innerHTML=$('#to').innerHTML=months.map((m,i)=>'<option value="'+i+'">'+dateLabel(m)+'</option>').join('');
$('#presets').innerHTML=[1,3,6,12,24].map(n=>'<button data-months="'+n+'">'+n+' mo</button>').join('');
$('#period').onclick=()=>toggleDates($('#range').hidden);
$('#from').onchange=()=>{if(+$('#to').value<+$('#from').value)$('#to').value=$('#from').value;};
$('#to').onchange=()=>{if(+$('#to').value<+$('#from').value)$('#from').value=$('#to').value;};
$('#apply').onclick=()=>{
  start=+$('#from').value;end=+$('#to').value;toggleDates(false);render();
};
document.addEventListener('click',e=>{
  if(!e.target.closest('.dates'))toggleDates(false);
  const b=e.target.closest('button');
  if(!b)return;
  const d=b.dataset;
  if(d.months){start=months.length-Number(d.months);end=months.length-1;toggleDates(false);render();}
  if(d.page)go(d.page);
  if(d.open){sport='running';selected=d.open;resolution='Detailed';go('Activities');}
  if(d.cells){allCells=!allCells;render();document.querySelector('[data-cells]').focus({preventScroll:true});}
  if(d.sport||d.resolution||d.trend){
    sport=d.sport||sport;resolution=d.resolution||resolution;trend=d.trend||trend;
    const attr=Object.keys(d)[0];
    render();
    document.querySelector('[data-'+attr+'="'+d[attr]+'"]').focus({preventScroll:true});
  }
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){toggleDates(false);$('#tip').hidden=true;}});
function tooltip(e){
  const el=e.target.closest('[data-tip]'), box=$('#tip');
  if(!el){box.hidden=true;return;}
  const rect=el.getBoundingClientRect();
  box.textContent=el.dataset.tip;
  box.hidden=false;
  const x=e.clientX||rect.left+rect.width/2,y=e.clientY||rect.top;
  box.style.left=Math.max(4,Math.min(innerWidth-box.offsetWidth-8,x+12))+'px';
  box.style.top=Math.max(4,Math.min(innerHeight-box.offsetHeight-8,y-box.offsetHeight-8))+'px';
}
document.addEventListener('pointermove',tooltip);
document.addEventListener('focusin',tooltip);
document.addEventListener('pointerdown',tooltip);
document.addEventListener('scroll',()=>{$('#tip').hidden=true;},true);
document.addEventListener('pointerout',()=>{$('#tip').hidden=true;});
window.addEventListener('resize',render);
render();
