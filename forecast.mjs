// Small supervised ridge-regression forecaster. Only observed device data trains it.
export const LIMITS = { temperature: 25, humidity: 48, mqRaw: 156 };
export const HORIZON_MS = 5 * 60_000;
const WINDOW_MS = 5 * 60_000;
const RANGES = {temperature:[-40,80],humidity:[0,100],mqRaw:[0,1023]};
const ERROR_FLOORS = {temperature:0.15,humidity:0.5,mqRaw:3};
const mean = a => a.reduce((s,x)=>s+x,0)/a.length;
const clamp = (x,key) => Math.min(RANGES[key][1],Math.max(RANGES[key][0],x));

function features(rows,i,key) {
  const end=rows[i].time;
  let start=i;
  while(start>0 && rows[start-1].time>=end-WINDOW_MS)start--;
  const window=rows.slice(start,i+1);
  if(window.length<16 || end-window[0].time<270_000 || window.some((r,j)=>
    !Number.isFinite(r[key]) || (j>0 && r.time-window[j-1].time>45_000)))return null;
  const values=window.map(r=>r[key]),avg=mean(values),times=window.map(r=>(r.time-end)/60_000),mt=mean(times);
  const variance=times.reduce((s,t)=>s+(t-mt)**2,0);
  const slope=times.reduce((s,t,j)=>s+(t-mt)*(values[j]-avg),0)/variance;
  const minute=window.find(r=>r.time>=end-60_000);
  const motion=window.filter(r=>r.motion!==null && r.motion!==undefined);
  return [rows[i][key],slope,rows[i][key]-minute[key],Math.sqrt(mean(values.map(v=>(v-avg)**2))),
    motion.length?mean(motion.map(r=>Number(r.motion))):0,motion.length/window.length];
}

function fit(examples) {
  const dimensions=examples[0].x.length;
  const means=Array.from({length:dimensions},(_,j)=>mean(examples.map(e=>e.x[j])));
  const scales=means.map((m,j)=>Math.sqrt(mean(examples.map(e=>(e.x[j]-m)**2)))||1);
  const transform=x=>[1,...x.map((v,j)=>(v-means[j])/scales[j])];
  const size=dimensions+1;
  const a=Array.from({length:size},()=>Array(size+1).fill(0));
  for(const e of examples){const x=transform(e.x);for(let j=0;j<size;j++){
    a[j][size]+=x[j]*e.y;for(let k=0;k<size;k++)a[j][k]+=x[j]*x[k];
  }}
  for(let j=1;j<size;j++)a[j][j]+=1; // L2 penalty; intercept is unpenalised.
  for(let j=0;j<size;j++){
    let pivot=j;for(let k=j+1;k<size;k++)if(Math.abs(a[k][j])>Math.abs(a[pivot][j]))pivot=k;
    [a[j],a[pivot]]=[a[pivot],a[j]];
    if(Math.abs(a[j][j])<1e-12)throw Error('Singular regression');
    const divisor=a[j][j];for(let k=j;k<=size;k++)a[j][k]/=divisor;
    for(let r=0;r<size;r++)if(r!==j){const factor=a[r][j];for(let k=j;k<=size;k++)a[r][k]-=factor*a[j][k];}
  }
  const weights=a.map(row=>row[size]);
  return x=>transform(x).reduce((sum,v,j)=>sum+v*weights[j],0);
}

export function forecastMetric(rows,key) {
  const currentFeatures=features(rows,rows.length-1,key);
  if(!currentFeatures)return {state:'insufficient_data',reason:'Need five continuous minutes of valid readings for this sensor.'};
  const examples=[];
  for(let i=0;i<rows.length;i++){
    const targetTime=rows[i].time+HORIZON_MS;
    if(targetTime>rows.at(-1).time)break;
    const x=features(rows,i,key);if(!x)continue;
    const target=rows.find((r,j)=>j>i && r.time>=targetTime);
    if(!target || target.time-targetTime>20_000 || !Number.isFinite(target[key]))continue;
    // A target separated by an outage must never become a training label.
    const path=rows.slice(i,rows.indexOf(target)+1);
    if(path.some((r,j)=>!Number.isFinite(r[key]) || (j && r.time-path[j-1].time>45_000)))continue;
    examples.push({x,y:target[key]-rows[i][key],at:rows[i].time,targetAt:target.time});
  }
  const validationSize=Math.min(40,Math.max(12,Math.floor(examples.length*.2)));
  const validation=examples.slice(-validationSize);
  // Purge overlapping five-minute labels before the holdout starts.
  const train=validation.length?examples.filter(e=>e.targetAt<validation[0].at):[];
  if(train.length<40 || validation.length<12)return {
    state:'learning',reason:'Collecting labelled five-minute outcomes. Usually needs about 30 minutes of uninterrupted uploads.',
    trainingCount:train.length,requiredTrainingCount:40,validationCount:validation.length};
  const candidate=fit(train);
  const candidateErrors=validation.map(e=>Math.abs(clamp(e.x[0]+candidate(e.x),key)-(e.x[0]+e.y)));
  const baselineErrors=validation.map(e=>Math.abs(e.y));
  const mlMae=mean(candidateErrors),baselineMae=mean(baselineErrors);
  const useML=mlMae<baselineMae*.95;
  const model=useML?fit(examples):()=>0;
  const estimate=clamp(currentFeatures[0]+model(currentFeatures),key);
  const residuals=(useML?candidateErrors:baselineErrors).slice().sort((a,b)=>a-b);
  const errorBand=Math.max(ERROR_FLOORS[key],residuals[Math.ceil(residuals.length*.9)-1]);
  return {state:'ready',model:useML?'ridge_regression':'persistence_baseline',estimate,
    lower:clamp(estimate-errorBand,key),upper:clamp(estimate+errorBand,key),errorBand,
    mae:useML?mlMae:baselineMae,mlMae,baselineMae,trainingCount:examples.length,
    evaluationTrainingCount:train.length,validationCount:validation.length,
    evaluationTrainingEnd:new Date(train.at(-1).targetAt).toISOString(),validationStart:new Date(validation[0].at).toISOString(),
    evaluationEnd:new Date(validation.at(-1).targetAt).toISOString(),
    reason:useML?'Learned model beat the unchanged-value baseline on the recent chronological holdout.':
      'The learned model has not improved on the unchanged-value baseline; using that baseline.'};
}

export class ForecastEngine {
  constructor(){this.states=new Map();}
  assess(input,now=Date.now()) {
    const latest=input.at(-1);
    if(!latest)return {status:'insufficient_data',metrics:{},horizonMinutes:5,thresholds:LIMITS};
    const rows=[];
    for(const r of input){
      const time=Date.parse(r.receivedAt);
      if(r.deviceId!==latest.deviceId || !Number.isFinite(time) || time>now || time<now-6*60*60_000)continue;
      if(rows.length && time-rows.at(-1).time<10_000)continue;
      rows.push({...r,time});
    }
    const stale=now-Date.parse(latest.receivedAt)>45_000;
    const metrics={};
    for(const key of Object.keys(LIMITS)){
      const current=latest[key],stateKey=latest.deviceId+':'+key;
      const previous=this.states.get(stateKey);
      let forecast;
      if(stale || !Number.isFinite(current) || !rows.length)forecast={state:stale?'offline':'missing',reason:stale?'Sensor uploads are stale.':'Current sensor reading is unavailable.'};
      else if(previous?.sample===latest.receivedAt)forecast=previous.forecast;
      else forecast=forecastMetric(rows,key);
      const strong=forecast.state==='ready' && forecast.model==='ridge_regression' && current<LIMITS[key] && forecast.lower>LIMITS[key];
      let streak=0;
      if(strong){
        streak=previous?.sample===latest.receivedAt?previous.streak:
          previous && Date.parse(latest.receivedAt)-Date.parse(previous.sample)<=45_000?previous.streak+1:1;
      }
      const status=stale?'offline':!Number.isFinite(current)?'missing':current>=LIMITS[key]?'current_exceedance':
        streak>=3?'predictive_warning':forecast.state==='ready' && forecast.estimate>LIMITS[key]?'watch':
          forecast.state==='ready'?'normal':'learning';
      metrics[key]={current,threshold:LIMITS[key],status,streak,forecast};
      this.states.set(stateKey,{sample:latest.receivedAt,forecast,streak});
    }
    if(this.states.size>384)this.states.clear();
    const statuses=Object.values(metrics).map(m=>m.status);
    const status=['offline','current_exceedance','predictive_warning','missing','watch','learning','normal'].find(s=>statuses.includes(s));
    return {status,deviceId:latest.deviceId,asOf:latest.receivedAt,
      horizonMinutes:5,forecastFor:new Date(Date.parse(latest.receivedAt)+HORIZON_MS).toISOString(),thresholds:LIMITS,metrics,
      note:'Fictional demonstration limits. Error bands are empirical, not calibrated confidence intervals. No clinical or air-quality safety claims.'};
  }
}
