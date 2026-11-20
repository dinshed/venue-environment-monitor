import test from 'node:test';
import assert from 'node:assert/strict';
import {ForecastEngine,LIMITS} from '../forecast.mjs';
const start=Date.parse('2026-11-20T00:00:00Z');
function series(n=240,temperature=i=>20+i*.02){return Array.from({length:n},(_,i)=>({
  id:i+1,deviceId:'test-device',receivedAt:new Date(start+i*15000).toISOString(),
  temperature:temperature(i),humidity:40,mqRaw:120,motion:i%4===0}));}
const assess=(engine,rows,offset=0)=>engine.assess(rows,Date.parse(rows.at(-1).receivedAt)+offset);

test('learned five-minute forecast anticipates a crossing before the current limit',()=>{
  const engine=new ForecastEngine();
  const rows=series();let a=assess(engine,rows),m=a.metrics.temperature;
  assert.equal(m.forecast.model,'ridge_regression');assert(m.current<LIMITS.temperature);
  assert(m.forecast.lower>25);assert(m.forecast.mlMae<m.forecast.baselineMae);
  assert(Date.parse(m.forecast.evaluationTrainingEnd)<Date.parse(m.forecast.validationStart));
  assert.equal(m.streak,1);assert.equal(m.status,'watch');
  // Refreshing the same data never increases the alert persistence counter.
  for(let i=0;i<5;i++)assert.equal(assess(engine,rows).metrics.temperature.streak,1);
  a=assess(engine,series(241));assert.equal(a.metrics.temperature.streak,2);
  a=assess(engine,series(242));assert.equal(a.metrics.temperature.status,'predictive_warning');
  assert.equal(a.status,'predictive_warning');
});
test('flat conditions prefer baseline and do not produce a predictive warning',()=>{
  const a=assess(new ForecastEngine(),series(240,()=>24));
  assert.equal(a.status,'normal');assert.equal(a.metrics.temperature.forecast.model,'persistence_baseline');
  assert.equal(a.metrics.temperature.forecast.estimate,24);
});
test('threshold equality counts as a current exceedance; missing and stale are distinct',()=>{
  const engine=new ForecastEngine(),rows=series(5,()=>25);
  let a=assess(engine,rows);assert.equal(a.metrics.temperature.status,'current_exceedance');
  rows.at(-1).humidity=49;rows.at(-1).mqRaw=200;
  a=assess(new ForecastEngine(),rows);assert.equal(a.metrics.humidity.status,'current_exceedance');
  assert.equal(a.metrics.mqRaw.status,'current_exceedance');
  rows.at(-1).temperature=null;
  a=assess(new ForecastEngine(),rows);assert.equal(a.metrics.temperature.status,'missing');
  a=assess(engine,rows,46000);assert.equal(a.status,'offline');assert.equal(a.metrics.humidity.forecast.state,'offline');
});
test('recent outage and invalid sensor windows pause forecasting; device histories stay separate',()=>{
  let rows=series();rows.at(-2).temperature=null;
  let a=assess(new ForecastEngine(),rows);assert.equal(a.metrics.temperature.forecast.state,'insufficient_data');
  rows=series();rows.at(-1).receivedAt=new Date(start+242*15000).toISOString();
  a=assess(new ForecastEngine(),rows);assert.equal(a.metrics.temperature.forecast.state,'insufficient_data');
  rows=series();rows.at(-1).deviceId='new-device';
  a=assess(new ForecastEngine(),rows);assert.equal(a.deviceId,'new-device');assert.equal(a.metrics.temperature.forecast.state,'insufficient_data');
  assert.equal(new ForecastEngine().assess([]).status,'insufficient_data');
});
