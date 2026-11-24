const $=id=>document.getElementById(id);
let readings=[],busy=false,activeView='overview';
const labels={temperature:'Temperature',humidity:'Relative humidity',mqRaw:'MQ-135 raw response'};
const units={temperature:'\u00b0C',humidity:'%',mqRaw:' ADC count'};
const format=(value,key)=>Number.isFinite(value)?(key==='mqRaw'?value.toFixed(0):value.toFixed(1))+units[key]:'Unavailable';
const precise=(value,key)=>Number.isFinite(value)?value.toFixed(key==='mqRaw'?1:2)+units[key]:'Unavailable';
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
const views={overview:['Overview','Environmental overview','Single-zone prototype for live conditions and motion review.'],trends:['Sensor trends','Patterns over time','Review climate readings, experimental MQ-135 response, and PIR samples.'],history:['Data log','The details behind the readings.','Review received measurements and export recent samples.'],validation:['One-hour validation','Experimental forecast history','Review paired one-hour estimates and later readings from this pilot.']};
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
function telemetry(environment,live,zone,forecast){
  const last=readings.at(-1),known=last&&last.motion!==null;
  const state=!live?(last?'offline':'unknown'):!known?'unknown':last.motion?'detected':'quiet';
  $('activityPanel').dataset.state=state;
  $('motion').textContent=state==='offline'?'Sensor offline':state==='unknown'?'Waiting for data':state==='detected'?'Motion detected':'No motion';
  $('motionDescription').textContent=state==='detected'?'Movement observed; NOC review required':state==='quiet'?'No movement observed in the latest interval':state==='offline'?'Waiting for fresh sensor uploads':'PIR may be settling or unavailable';
  const movement=readings.filter(r=>r.motion===true).at(-1);
  $('motionLastSeen').textContent=movement?'Last motion sample: '+new Date(movement.receivedAt).toLocaleTimeString():'No motion in available history';
  motionBars('motionTimeline',readings.slice(-48));motionBars('motionHistory',readings.slice(-100));
  $('sensorsOnline').textContent=`${live&&last?Object.keys(labels).filter(k=>Number.isFinite(last[k])).length+Number(known):0} / 4`;
  const metrics=Object.values(environment?.metrics||{});
  $('currentAlerts').textContent=live?metrics.filter(m=>['below_range','above_range'].includes(m.status)).length:'-';
  const forecastCount=Object.values(forecast?.metrics||{}).filter(metric=>metric.forecast?.state==='ready'&&Number.isFinite(metric.forecast.estimate)).length;
  $('forecastReady').textContent=`${live?forecastCount:0} / 2`;
  $('zoneName').textContent=zone?.name||'Unmapped device';
  $('historyCount').textContent=`Showing latest ${Math.min(50,readings.length)} of ${readings.length} loaded readings. CSV exports all loaded readings.`;
}
function renderEnvironment(environment){
  const statusLabels={normal:'Within provisional profile',current_alert:'Current rule breach',stale:'Readings are stale',incomplete:'Environmental data incomplete',missing:'Environmental data unavailable',no_data:'Waiting for sensor data',unmapped:'Device is not mapped'};
  const status=environment?.status||'no_data';
  $('environmentPanel').dataset.status=status;
  $('environmentStatus').textContent=statusLabels[status]||'Status unavailable';
  $('environmentHeading').textContent=environment?.zone?.name||'Zone conditions.';
  const summary={
    normal:'Temperature, relative humidity and MQ-135 response are within their provisional actuator limits. Dew point is displayed for reference only.',
    current_alert:'A temperature, relative-humidity or MQ-135 threshold is crossed. The alert card names the measurement and recommended response.',
    stale:'The latest cloud receipt is older than the freshness limit. Treat the environmental status as unavailable until new readings arrive.',
    incomplete:'One or more environmental inputs are unavailable, so the profile cannot be fully assessed.',
    missing:'Environmental inputs are unavailable, so the profile cannot be assessed.',
    no_data:'No readings have arrived yet.',
    unmapped:'This device has no datacentre zone mapping.'
  };
  $('environmentSummary').textContent=summary[status]||'Environmental status is unavailable.';
  $('forecastTime').textContent='One-hour forecasts refresh every minute from the latest ThingSpeak readings.';
  const metrics=environment?.metrics||{};
  const rules=environment?.rules||{};
  const defs=[
    {key:'temperatureC',title:'Temperature',rule:`${rules.temperatureC?.low??18}-${rules.temperatureC?.high??27} °C`,digits:1},
    {key:'relativeHumidityPct',title:'Relative humidity',rule:`Upper cap ${rules.relativeHumidityPct?.high??50}%`,digits:1},
    {key:'mq135Raw',title:'MQ-135 raw response',rule:`Provisional alert above ${rules.mq135Raw?.high??600} ADC counts`,digits:0},
    {key:'dewPointC',title:'Calculated dew point',rule:'Monitor only; does not control the actuator',digits:1}
  ];
  $('environmentCards').replaceChildren(...defs.map(def=>{
    const metric=metrics[def.key]||{value:null,status:'missing'};
    const tone=metric.status==='within_range'?'green':['above_range','below_range'].includes(metric.status)&&def.key!=='dewPointC'?'red':metric.status==='stale'?'amber':'neutral';
    const state=metric.status==='within_range'?'Within range':metric.status==='below_range'?(def.key==='dewPointC'?'Below reference range':'Below provisional limit'):metric.status==='above_range'?(def.key==='dewPointC'?'Above reference range':'Above provisional limit'):metric.status==='stale'?'Stale':'Unavailable';
    const card=document.createElement('section');card.className='sensor-comparison';
    const title=document.createElement('h3');title.textContent=def.title;
    const reading=document.createElement('article');reading.className='reading-card';reading.dataset.tone=tone;
    const label=document.createElement('p');label.className='reading-label';label.textContent='LATEST VALUE';
    const value=document.createElement('h4');value.className='reading-value';value.textContent=Number.isFinite(metric.value)?`${metric.value.toFixed(def.digits)}${metric.unit}`:'Unavailable';
    const stateText=document.createElement('p');stateText.className='card-status';stateText.textContent=state;
    const rule=document.createElement('p');rule.className='card-detail';rule.textContent=`${def.key==='dewPointC'?'Reference:':'Provisional rule:'} ${def.rule}`;
    reading.append(label,value,stateText,rule);card.append(title,reading);return card;
  }));
}
function renderForecasts(assessment){
  const keys=['temperature','humidity'];
  const metrics=assessment?.metrics||{};
  const issuedAt=assessment?.issuedAt,forecastFor=assessment?.forecastFor;
  $('forecastTime').textContent=forecastFor?`Issued ${new Date(issuedAt).toLocaleString()} / target ${new Date(forecastFor).toLocaleString()} / exact horizon: 60 minutes`:'One-hour forecast is waiting for fresh sensor data.';
  const eligible=keys.map(key=>metrics[key]?.forecast).filter(Boolean);
  const models=eligible.map(f=>f.model);
  const stateText=models.includes('ridge_trend')?'Trend model passed a chronological holdout; results remain experimental.':models.includes('live_linear_trend')?'Live trend forecast refreshed every minute from recent samples; experimental, not an operational warning.':models.includes('persistence_baseline')?'Using the persistence baseline until enough recent data supports a trend forecast.':'Forecast is unavailable.';
  $('forecastValidationText').textContent=stateText;
  $('forecastCards').replaceChildren(...keys.map(key=>{
    const metric=metrics[key]||{};const forecast=metric.forecast||{};
    const box=document.createElement('section');box.className='sensor-comparison';
    const title=document.createElement('h3');title.textContent=`${labels[key]} / +60 min`;
    const card=document.createElement('article');card.className='reading-card';card.dataset.tone='neutral';
    const label=document.createElement('p');label.className='reading-label';label.textContent='EXPERIMENTAL ESTIMATE';
    const value=document.createElement('h4');value.className='reading-value';value.textContent=format(forecast.estimate,key);
    const method=document.createElement('p');method.className='card-status';method.textContent=forecast.model==='ridge_trend'?'Validated trend model':forecast.model==='live_linear_trend'?'Live 15-minute trend':forecast.model==='persistence_baseline'?'Persistence baseline':'Waiting for history';
    const baseline=document.createElement('p');baseline.className='card-detail';baseline.textContent=Number.isFinite(forecast.baselineEstimate)?`Persistence comparison: ${format(forecast.baselineEstimate,key)}`:forecast.reason||'Waiting for data.';
    card.append(label,value,method,baseline);
    if(Number.isFinite(forecast.mae)){
      const evidence=document.createElement('p');evidence.className='card-detail';
      evidence.textContent=`One-night holdout (${forecast.holdoutCount} outcomes): MAE ${precise(forecast.mae,key)}; persistence MAE ${precise(forecast.baselineMae,key)}; RMSE ${precise(forecast.rmse,key)}.`;
      card.append(evidence);
    }
    box.append(title,card);return box;
  }));
}
function renderValidation(report){
  const v=report||{matched:0,pending:0,expired:0,groups:[],recent:[]};
  $('validationMatched').textContent=v.matched;$('validationPending').textContent=v.pending;$('validationExpired').textContent=v.expired;
  $('validationSummary').textContent=v.matched?`Experimental one-hour pilot for ${v.deviceId}. Scores below use ${v.evaluatedWindow} recently matched forecast outcomes. The one-night sample does not establish operational reliability.`:
    v.pending?'One-hour forecasts are being saved before their future outcomes arrive.':
      'No matched one-hour outcomes yet. Forecasts are experimental and will be compared with persistence.';
  const row=values=>{const tr=document.createElement('tr');for(const value of values){const td=document.createElement('td');td.textContent=value;tr.append(td);}return tr;};
  const empty=(message,colspan=8)=>{const tr=row([message]);tr.firstChild.colSpan=colspan;return tr;};
  $('validationRows').replaceChildren(...(v.groups.length?v.groups.map(g=>row([
    labels[g.sensor]||g.sensor,g.model==='ridge_trend'?'Trend regression':g.model==='live_linear_trend'?'Live linear trend':'Persistence baseline',g.count,
    precise(g.mae,g.sensor),precise(g.rmse,g.sensor),precise(g.bias,g.sensor),precise(g.baselineMae,g.sensor),g.improvementPercent===null?'N/A (zero baseline error)':g.improvementPercent.toFixed(1)+'%'
  ])):[empty('Waiting for matched one-hour outcomes.')]));
  $('validationRecent').replaceChildren(...(v.recent.length?v.recent.map(r=>row([
    labels[r.sensor]||r.sensor,new Date(r.issuedAt).toLocaleTimeString(),new Date(r.targetAt).toLocaleTimeString(),
    precise(r.estimate,r.sensor),precise(r.actual,r.sensor),precise(Math.abs(r.estimate-r.actual),r.sensor)
  ])):[empty('New predictions will appear here after an outcome is matched.',6)]));
}
function renderMotionEvents(events=[]){
  const container=$('motionEvents');
  const awaiting=events.filter(event=>event.reviewState!=='reviewed').length;
  $('motionReviewCount').textContent=awaiting?`${awaiting} to review`:'All reviewed';
  $('motionReviewSummary').textContent=events.length?`${events.length} recent motion intervals. Motion does not affect the LED.`:'No motion intervals recorded.';
  if(!events.length){container.replaceChildren(Object.assign(document.createElement('p'),{className:'muted-meta',textContent:'No PIR motion intervals have been recorded.'}));return;}
  const statusLabels={active:'Active motion',cleared:'Motion cleared',interrupted:'Data interrupted'};
  container.replaceChildren(...events.map(event=>{
    const row=document.createElement('article');row.className='motion-event';row.dataset.status=event.status;
    const details=document.createElement('div');details.className='motion-event-details';
    const title=document.createElement('strong');title.textContent=statusLabels[event.status]||'Motion interval';
    const zone=document.createElement('span');zone.textContent=event.zoneId||'Unmapped zone';
    const time=document.createElement('span');
    const start=new Date(event.firstSeenAt).toLocaleString();
    const end=event.clearedAt?new Date(event.clearedAt).toLocaleString():new Date(event.lastSeenAt).toLocaleString();
    time.textContent=event.status==='active'?`First seen ${start}; last positive sample ${end}`:`${start} to ${end}`;
    const review=document.createElement('span');review.className='motion-review-state';review.textContent=event.reviewState==='reviewed'?`Reviewed ${event.reviewedAt?new Date(event.reviewedAt).toLocaleString():''}`:'Awaiting NOC review';
    details.append(title,zone,time,review);
    row.append(details);
    const close=document.createElement('button');close.className='button-secondary';close.type='button';close.dataset.reviewEvent=event.eventId;
    close.textContent=event.reviewState==='reviewed'?'Review closed':'Close review';close.disabled=event.reviewState==='reviewed';row.append(close);
    return row;
  }));
}
function renderEnvironmentalAlerts(alerts=[]){
  const panel=$('alertPanel'),container=$('environmentAlerts');
  const active=alerts.filter(alert=>alert.status==='active');
  panel.hidden=active.length===0;
  $('alertCount').textContent=`${active.length} active`;
  $('currentAlerts').textContent=active.length;
  if(!active.length){container.replaceChildren();return;}
  container.replaceChildren(...active.map(alert=>{
    const card=document.createElement('article');card.className='environment-alert';card.dataset.acknowledged=alert.acknowledgedAt?'true':'false';
    const head=document.createElement('div');head.className='environment-alert-head';
    const title=document.createElement('strong');title.textContent=`${alert.parameter} ${alert.direction} limit`;
    const value=document.createElement('span');value.textContent=`${Number(alert.value).toFixed(alert.sensor==='mqRaw'?0:1)} ${alert.unit} / limit ${Number(alert.threshold).toFixed(alert.sensor==='mqRaw'?0:1)} ${alert.unit}`;
    head.append(title,value);
    const action=document.createElement('p');action.className='environment-alert-action';action.textContent=alert.recommendation;
    const status=document.createElement('p');status.className='environment-alert-status';status.textContent=alert.acknowledgedAt?'Cleared by engineer; awaiting a sensor reading back within the limit. The red LED remains on while the breach continues.':'Active — review the recommended response, then clear this alert to acknowledge it.';
    card.append(head,action,status);
    if(!alert.acknowledgedAt){const button=document.createElement('button');button.className='button-secondary';button.type='button';button.dataset.clearAlert=alert.alertId;button.textContent='Clear alert';card.append(button);}
    return card;
  }));
}
function renderActuator(command){
  const state=command?.state||'unknown';
  const labels={green:'Green — stable',amber:'Amber — warning',amber_blink:'Blinking amber — review required',red:'Red — environmental limit crossed'};
  const reasons={
    within_environmental_profile:'Temperature, humidity and MQ-135 response are within their configured limits. Motion review does not affect this light.',
    approaching_environmental_limit:'A temperature, humidity or MQ-135 reading is approaching its configured limit.',
    sensor_data_stale:'Sensor data is stale; check the device and telemetry path.',
    sensor_data_incomplete:'A required sensor reading is missing; check the sensor path.',
    no_sensor_data:'No readings are available; check the device and cloud connection.',
    environmental_threshold:'One or more environmental limits are crossed. Follow the sensor-specific action listed below.'
  };
  $('actuatorCard').dataset.state=state;
  $('actuatorLabel').textContent=labels[state]||'Command unavailable';
  const specific=command?.alerts?.map(alert=>`${alert.parameter}: ${Number(alert.value).toFixed(alert.unit==='ADC count'?0:1)} ${alert.unit} ${alert.direction} the ${Number(alert.threshold).toFixed(alert.unit==='ADC count'?0:1)} ${alert.unit} limit. ${alert.recommendation}`).join(' ');
  $('actuatorReason').textContent=specific||reasons[command?.reason]||'The LED will blink amber when a valid command is unavailable.';
  $('actuatorCommandState').textContent=state==='unknown'?'Unavailable':state.replace('_',' ');
}
async function refresh(){
  if(busy)return;busy=true;
  try{
    const [res,eventRes]=await Promise.all([fetch('/api/readings'),fetch('/api/events?type=motion&limit=50')]);
    if(!res.ok||!eventRes.ok)throw Error(res.status===502?'ThingSpeak data is unavailable right now.':'Server unavailable');
    const [data,eventData]=await Promise.all([res.json(),eventRes.json()]);readings=data.readings;$('dashboard').hidden=false;
    const last=readings.at(-1),age=last?(Date.now()-Date.parse(last.receivedAt))/1000:Infinity;
    const cloudSource=data.source==='ThingSpeak',cloudLive=data.sourceStatus==='live';
    $('connection').textContent=cloudSource?(data.sourceStatus==='stale'?'ThingSpeak cache (upstream unavailable)':age<=45?'ThingSpeak live':last?'ThingSpeak data stale':'Waiting for ThingSpeak data'):age<=45?'Live connection':last?'Sensor offline':'Waiting for device';$('connection').dataset.state=cloudLive&&age<=45?'live':last?'offline':'waiting';$('updated').textContent=last?new Date(last.receivedAt).toLocaleString():'No readings received';
    telemetry(data.environment,age<=45,data.zone,data.forecast);
    renderActuator(data.actuator);
    renderEnvironmentalAlerts(data.alerts||[]);
    renderEnvironment(data.environment);
    renderForecasts(data.forecast);
    renderMotionEvents(eventData.events);
    renderValidation(data.validation);
    $('notice').textContent=!last?'Connect your device to start monitoring.':age>45?'Readings are stale. Check device power, Wi-Fi and the USB bridge.':[last.temperature===null||last.humidity===null?'DHT22 reading unavailable.':'',last.mqRaw===null?'MQ-135 data missing or stale.':'',last.motion===null?'PIR is settling.':''].filter(Boolean).join(' ');
    $('rows').replaceChildren(...readings.slice(-50).reverse().map(r=>{const tr=document.createElement('tr');for(const value of [new Date(r.receivedAt).toLocaleString(),r.zoneId||r.deviceId,r.temperature===null?'-':r.temperature.toFixed(1),r.humidity===null?'-':r.humidity.toFixed(1),r.mqRaw??'-',r.motion===null?'Unknown':r.motion?'Detected':'Quiet']){const td=document.createElement('td');td.textContent=value;tr.append(td);}return tr;}));if(activeView==='trends')draw();
  }catch(error){const cloudError=error instanceof Error&&error.message.startsWith('ThingSpeak');$('connection').textContent=cloudError?'ThingSpeak unavailable':'Connection interrupted';$('connection').dataset.state='offline';$('notice').textContent=cloudError?`${error.message} Displayed readings may be stale.`:'Dashboard cannot reach the server. Displayed readings may be stale.';telemetry(null,false,null,null);renderEnvironment({status:'stale',metrics:{}});renderForecasts(null);}finally{busy=false;}
}
$('environmentAlerts').addEventListener('click',async event=>{
  const button=event.target.closest('[data-clear-alert]');if(!button)return;
  button.disabled=true;
  try{const response=await fetch(`/api/alerts/${button.dataset.clearAlert}/clear`,{method:'POST'});if(!response.ok)throw Error('Could not clear the alert.');await refresh();}
  catch(error){button.disabled=false;$('notice').textContent=error.message;}
});
$('motionEvents').addEventListener('click',async event=>{
  const button=event.target.closest('[data-review-event]');if(!button)return;
  button.disabled=true;
  try{const response=await fetch(`/api/events/${button.dataset.reviewEvent}/review`,{method:'POST'});if(!response.ok)throw Error('Could not close the motion review.');await refresh();}
  catch(error){button.disabled=false;$('notice').textContent=error.message;}
});
$('export').onclick=()=>{const fields=['receivedAt','zoneId','deviceId','temperature','humidity','mqRaw','motion'];const csv=[fields.join(','),...readings.map(r=>fields.map(f=>r[f]??'').join(','))].join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'})),a=document.createElement('a');a.href=url;a.download='datacentre-readings.csv';a.click();URL.revokeObjectURL(url);};
$('validationExport').onclick=()=>{const a=document.createElement('a');a.href='/api/validation/export';a.download='datacentre-one-hour-validation.json';a.click();};
window.addEventListener('resize',()=>{if(!$('dashboard').hidden)draw();});refresh();setInterval(refresh,5000);
