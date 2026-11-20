import {cardState} from '/card-state.js';
const $=id=>document.getElementById(id);
let readings=[],busy=false,activeView='overview';
const labels={temperature:'Temperature',humidity:'Humidity',mqRaw:'MQ-135 raw'};
const units={temperature:'\u00b0C',humidity:'%',mqRaw:' raw'};
const statuses={current_exceedance:'At or above threshold',predictive_warning:'Predictive warning',watch:'Forecast watch',normal:'No crossing predicted',learning:'Learning',missing:'Sensor unavailable',offline:'Sensor offline',insufficient_data:'Waiting for data'};
const format=(value,key)=>Number.isFinite(value)?(key==='mqRaw'?value.toFixed(0):value.toFixed(1))+units[key]:'Unavailable';
const precise=(value,key)=>Number.isFinite(value)?value.toFixed(key==='mqRaw'?1:2)+units[key]:'Unavailable';
const showLogin=()=>{$('login').hidden=false;$('dashboard').hidden=true;$('logout').hidden=true;$('connection').textContent='Sign in required';};
function chart(id,series,fixedMax){
  const canvas=$(id),w=canvas.clientWidth,h=260,dpr=window.devicePixelRatio||1;
  if(!w)return;
  canvas.width=w*dpr;canvas.height=h*dpr;
  const c=canvas.getContext('2d');c.scale(dpr,dpr);
  const pad=30,min=Math.min(0,...readings.flatMap(r=>series.map(s=>r[s.key]??0))),max=fixedMax||Math.max(40,...readings.flatMap(r=>series.map(s=>r[s.key]??0)))*1.1;
  c.font='10px Segoe UI';
  for(let i=0;i<=4;i++){const y=15+(h-45)*i/4;c.strokeStyle='#e9eeea';c.beginPath();c.moveTo(pad,y);c.lineTo(w-8,y);c.stroke();c.fillStyle='#7a8d81';c.fillText(Math.round(max-(max-min)*i/4),0,y+3);}
  const first=Date.parse(readings[0]?.receivedAt),last=Date.parse(readings.at(-1)?.receivedAt),span=Math.max(1,last-first);
  for(const s of series){c.strokeStyle=s.color;c.lineWidth=2;c.lineJoin='round';c.beginPath();let active=false;readings.forEach((r,i)=>{if(r[s.key]===null){active=false;return;}const x=pad+(Date.parse(r.receivedAt)-first)*(w-pad-8)/span,y=15+(1-(r[s.key]-min)/(max-min))*(h-45);if(i && Date.parse(r.receivedAt)-Date.parse(readings[i-1].receivedAt)>45000)active=false;if(active)c.lineTo(x,y);else c.moveTo(x,y);active=true;});c.stroke();}
  c.fillStyle='#7a8d81';if(!readings.length)c.fillText('Waiting for sensor readings',pad+15,95);else{c.fillText(new Date(first).toLocaleTimeString(),pad,h-5);const endLabel=new Date(last).toLocaleTimeString();c.fillText(endLabel,Math.max(pad,w-c.measureText(endLabel).width-8),h-5);}
}
function draw(){chart('climate',[{key:'temperature',color:'#287d70'},{key:'humidity',color:'#8c70b1'}]);chart('air',[{key:'mqRaw',color:'#c39842'}],1023);}
const views={overview:['Overview','Environment overview','Your space, understood in real time.'],trends:['Sensor trends','Patterns over time','Explore how the environment and activity are changing.'],history:['Data log','The details behind the signal.','Review received measurements and export your latest samples.'],validation:['Validation','Do the predictions hold up?','Compare saved forecasts with the readings that actually followed.']};
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>{
  activeView=button.dataset.view;
  document.querySelectorAll('[data-view]').forEach(b=>{b.classList.toggle('active',b===button);if(b===button)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  document.querySelectorAll('[data-panel]').forEach(panel=>{panel.hidden=panel.dataset.panel!==activeView;});
  const [name,title,subtitle]=views[activeView];$('viewName').textContent=name;$('pageTitle').textContent=title;$('pageSubtitle').textContent=subtitle;
  if(activeView==='trends')requestAnimationFrame(draw);
}));
function motionBars(id,samples){
  $(id).replaceChildren(...samples.map(r=>{const bar=document.createElement('span');bar.dataset.motion=r.motion===null?'unknown':r.motion?'yes':'no';bar.title=`${new Date(r.receivedAt).toLocaleString()}: ${r.motion===null?'Unavailable':r.motion?'Motion detected':'No motion'}`;return bar;}));
}
function telemetry(assessment,live){
  const last=readings.at(-1),known=last&&last.motion!==null;
  const state=!live?(last?'offline':'unknown'):!known?'unknown':last.motion?'detected':'quiet';
  $('activityPanel').dataset.state=state;
  $('motion').textContent=state==='offline'?'Sensor offline':state==='unknown'?'Waiting for data':state==='detected'?'Motion detected':'No motion';
  $('motionDescription').textContent=state==='detected'?'Movement registered in the latest interval':state==='quiet'?'No movement in the latest interval':state==='offline'?'Waiting for fresh sensor uploads':'PIR may be settling or unavailable';
  const movement=readings.filter(r=>r.motion===true).at(-1);
  $('motionLastSeen').textContent=movement?'Last movement: '+new Date(movement.receivedAt).toLocaleTimeString():'No movement in available history';
  motionBars('motionTimeline',readings.slice(-48));motionBars('motionHistory',readings.slice(-100));
  $('sensorsOnline').textContent=`${live&&last?Object.keys(labels).filter(k=>Number.isFinite(last[k])).length+Number(known):0} / 4`;
  const metrics=Object.values(assessment?.metrics||{});
  $('currentAlerts').textContent=live?metrics.filter(m=>Number.isFinite(m.current)&&m.current>=m.threshold).length:'-';
  $('forecastReady').textContent=`${live?metrics.filter(m=>m.forecast.state==='ready').length:0} / 3`;
  $('historyCount').textContent=`Showing latest ${Math.min(50,readings.length)} of ${readings.length} loaded readings. CSV exports all loaded readings.`;
}
function renderValidation(report){
  const v=report||{matched:0,pending:0,expired:0,groups:[],recent:[]};
  $('validationMatched').textContent=v.matched;$('validationPending').textContent=v.pending;$('validationExpired').textContent=v.expired;
  $('validationSummary').textContent=v.matched?`Pilot evaluation for ${v.deviceId}. Scores below use ${v.evaluatedWindow} recently matched forecasts. This is evidence gathering, not a safety certification.`:
    v.pending?'Forecasts are being recorded. Their first real outcomes can be checked five minutes after issue.':
      'No scored forecasts yet. Once a sensor model is ready, new uploads save its predictions automatically. Comparisons start five minutes later.';
  const row=values=>{const tr=document.createElement('tr');for(const value of values){const td=document.createElement('td');td.textContent=value;tr.append(td);}return tr;};
  const empty=message=>{const tr=row([message]);tr.firstChild.colSpan=6;return tr;};
  $('validationRows').replaceChildren(...(v.groups.length?v.groups.map(g=>row([
    labels[g.sensor],g.model==='ridge_regression'?'Learned regression':'No-change baseline',g.count,
    precise(g.mae,g.sensor),precise(g.baselineMae,g.sensor),g.improvementPercent===null?'N/A (zero baseline error)':g.improvementPercent.toFixed(1)+'%'
  ])):[empty('Waiting for matched five-minute outcomes.')]));
  $('validationRecent').replaceChildren(...(v.recent.length?v.recent.map(r=>row([
    labels[r.sensor],new Date(r.issuedAt).toLocaleTimeString(),new Date(r.targetAt).toLocaleTimeString(),
    precise(r.estimate,r.sensor),precise(r.actual,r.sensor),precise(Math.abs(r.estimate-r.actual),r.sensor)
  ])):[empty('New predictions will appear here after an outcome is matched.')]));
}
function predictions(assessment){
  const a=assessment||{status:'insufficient_data',metrics:{}};
  $('predictionStatus').textContent=statuses[a.status]||'Forecast unavailable';$('predictionPanel').dataset.status=a.status;
  const summaries={current_exceedance:'One or more live readings are at or above your demonstration limits. The forecasts below separately show the outlook.',predictive_warning:'A learned forecast has remained above a limit, including its error band, for at least three distinct uploads. This is an early warning before a measured crossing.',watch:'A forecast suggests a crossing, but the error band or persistence checks do not yet support a predictive warning.',normal:'No crossing is predicted in five minutes for the available sensors. This is not a safety guarantee.',learning:'The model is collecting five-minute outcomes. Current exceedances can still be reported while it learns.',missing:'A sensor is unavailable. Review the individual results; missing values are not treated as normal.',offline:'Uploads are stale. Predictive alerts are paused until fresh readings arrive.',insufficient_data:'Waiting for sensor readings. Typically allow about 30 minutes of continuous history for model evaluation.'};
  $('predictionSummary').textContent=summaries[a.status]||'Forecast unavailable.';
  $('forecastTime').textContent=a.forecastFor?`Device ${a.deviceId} / forecast for ${new Date(a.forecastFor).toLocaleTimeString()} / based on ${new Date(a.asOf).toLocaleTimeString()}`:'';
  const expanded=new Set([...document.querySelectorAll('.sensor-comparison')].filter(e=>e.querySelector('details')?.open).map(e=>e.dataset.sensor));
  $('predictions').replaceChildren(...Object.keys(labels).map(key=>{
    const m=a.metrics[key]||{current:null,threshold:{temperature:25,humidity:48,mqRaw:156}[key],forecast:{state:'insufficient_data',reason:'Waiting for sensor data.'}};
    const f=m.forecast,tone=cardState(m,a.status==='offline'||m.status==='offline');
    const box=document.createElement('section');box.className='sensor-comparison';box.dataset.sensor=key;
    const title=document.createElement('h3');title.textContent=labels[key];
    const pair=document.createElement('div');pair.className='card-pair';
    const actual=document.createElement('article');actual.className='reading-card';actual.dataset.tone=tone.actual;
    const actualLabel=document.createElement('p');actualLabel.className='reading-label';actualLabel.textContent='ACTUAL / NOW';
    const actualValue=document.createElement('h4');actualValue.className='reading-value';actualValue.textContent=format(m.current,key);
    const actualStatus=document.createElement('p');actualStatus.className='card-status';actualStatus.textContent=tone.actual==='neutral'?'Data unavailable':tone.label;
    const limit=document.createElement('p');limit.className='card-detail';limit.textContent=`Threshold: ${format(m.threshold,key)} or above`;
    actual.append(actualLabel,actualValue,actualStatus,limit);
    const forecast=document.createElement('article');forecast.className='reading-card';forecast.dataset.tone=tone.forecast;
    const forecastLabel=document.createElement('p');forecastLabel.className='reading-label';forecastLabel.textContent='FORECAST / +5 MIN';
    const forecastValue=document.createElement('h4');forecastValue.className='reading-value';forecastValue.textContent=f.state==='ready'?format(f.estimate,key):'Not ready';
    const forecastStatus=document.createElement('p');forecastStatus.className='card-status';forecastStatus.textContent=tone.actual==='red'?tone.label:tone.forecast==='amber'?tone.label:statuses[m.status]||'Waiting for data';
    const note=document.createElement('p');note.className='card-detail';note.textContent=f.state==='ready'?`Error band: ${precise(f.lower,key)} to ${precise(f.upper,key)}`:f.reason;
    forecast.append(forecastLabel,forecastValue,forecastStatus,note);
    pair.append(actual,forecast);
    const details=document.createElement('details');details.className='model-details';details.open=expanded.has(key);
    const summary=document.createElement('summary');summary.textContent='Forecast details';
    const explanation=document.createElement('p');explanation.className='forecast-explanation';
    explanation.textContent=f.state==='ready'?`${f.model==='ridge_regression'?'Learned ridge regression':'Unchanged-value baseline'}. Recent mean absolute error: ${precise(f.mae,key)}; baseline: ${precise(f.baselineMae,key)}. Evaluated on ${f.validationCount} historical outcomes. ${f.reason}${m.streak?` Sustained ${Math.min(m.streak,3)}/3 uploads.`:''}`:f.reason+(f.trainingCount!==undefined?` Training examples: ${f.trainingCount}/${f.requiredTrainingCount}.`:'');
    details.append(summary,explanation);box.append(title,pair,details);return box;
  }));
}
async function refresh(){
  if(busy)return;busy=true;
  try{
    const res=await fetch('/api/readings');if(res.status===401){showLogin();return;}if(!res.ok)throw Error('Server unavailable');
    const data=await res.json();readings=data.readings;$('login').hidden=true;$('dashboard').hidden=false;$('logout').hidden=false;
    const last=readings.at(-1),age=last?(Date.now()-Date.parse(last.receivedAt))/1000:Infinity;
    $('connection').textContent=age<=45?'Live connection':last?'Sensor offline':'Waiting for device';$('connection').dataset.state=age<=45?'live':last?'offline':'waiting';$('updated').textContent=last?new Date(last.receivedAt).toLocaleString():'No readings received';
    telemetry(data.assessment,age<=45);
    renderValidation(data.validation);
    $('notice').textContent=!last?'Connect your device to start monitoring.':age>45?'Readings are stale. Check device power, Wi-Fi and the USB bridge.':[last.temperature===null||last.humidity===null?'DHT22 reading unavailable.':'',last.mqRaw===null?'MQ-135 data missing or stale.':'',last.motion===null?'PIR is settling.':''].filter(Boolean).join(' ');
    $('rows').replaceChildren(...readings.slice(-50).reverse().map(r=>{const tr=document.createElement('tr');for(const value of [new Date(r.receivedAt).toLocaleString(),r.deviceId,r.temperature===null?'-':r.temperature.toFixed(1),r.humidity===null?'-':r.humidity.toFixed(1),r.mqRaw??'-',r.motion===null?'Unknown':r.motion?'Detected':'Quiet']){const td=document.createElement('td');td.textContent=value;tr.append(td);}return tr;}));predictions(data.assessment);if(activeView==='trends')draw();
  }catch{$('connection').textContent='Connection interrupted';$('connection').dataset.state='offline';$('notice').textContent='Dashboard cannot reach the server. Displayed readings may be stale.';telemetry(null,false);predictions({status:'offline',metrics:{}});}finally{busy=false;}
}
$('login').addEventListener('submit',async e=>{e.preventDefault();$('loginError').textContent='';try{const res=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('password').value})});if(!res.ok)throw Error('Sign-in failed. Check your password.');$('password').value='';await refresh();}catch(e){$('loginError').textContent=e.message;}});
$('logout').onclick=async()=>{await fetch('/api/logout',{method:'POST'});readings=[];showLogin();};
$('export').onclick=()=>{const fields=['receivedAt','deviceId','temperature','humidity','mqRaw','motion'];const csv=[fields.join(','),...readings.map(r=>fields.map(f=>r[f]??'').join(','))].join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'})),a=document.createElement('a');a.href=url;a.download='venue-readings.csv';a.click();URL.revokeObjectURL(url);};
$('validationExport').onclick=()=>{const a=document.createElement('a');a.href='/api/validation/export';a.download='venue-forecast-validation.json';a.click();};
window.addEventListener('resize',()=>{if(!$('dashboard').hidden)draw();});refresh();setInterval(refresh,5000);

