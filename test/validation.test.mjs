import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ValidationStore} from '../validation.mjs';
const t=Date.parse('2026-11-20T00:00:00Z'),iso=ms=>new Date(ms).toISOString();
function fixture(){const db=new DatabaseSync(':memory:');return {db,store:new ValidationStore(db)};}
function prediction(model='ridge_regression'){return {deviceId:'venue-01',status:'normal',asOf:iso(t),forecastFor:iso(t+300000),metrics:{temperature:{current:24,threshold:25,forecast:{state:'ready',model,estimate:26,lower:25,upper:27}}}};}
test('future outcomes are matched only after target time and only once, with paired baseline error',()=>{
  const {db,store}=fixture();try{
    store.record(prediction());store.record(prediction());
    store.observe({deviceId:'venue-01',receivedAt:iso(t+299000),temperature:100});
    assert.equal(store.summary('venue-01',t+299000).matched,0);
    store.observe({deviceId:'other-device',receivedAt:iso(t+300000),temperature:26});
    assert.equal(store.summary('venue-01',t+300000).matched,0);
    store.observe({deviceId:'venue-01',receivedAt:iso(t+300000),temperature:25.5});
    store.observe({deviceId:'venue-01',receivedAt:iso(t+315000),temperature:40});
    const s=store.summary('venue-01',t+315000);
    assert.equal(s.matched,1);assert.equal(s.pending,0);assert.equal(s.groups[0].mae,.5);
    assert.equal(s.groups[0].baselineMae,1.5);assert.equal(s.groups[0].empiricalCoverage,1);
    assert.equal(s.recent[0].actual,25.5);
  }finally{db.close();}
});
test('missing values may match within tolerance, late/outage outcomes expire and never count',()=>{
  const {db,store}=fixture();try{
    store.record(prediction());
    store.observe({deviceId:'venue-01',receivedAt:iso(t+300000),temperature:null});
    store.observe({deviceId:'venue-01',receivedAt:iso(t+330000),temperature:26});
    assert.equal(store.summary('venue-01',t+330000).matched,1);
    db.exec('DELETE FROM forecast_validation');store.record(prediction());
    store.observe({deviceId:'venue-01',receivedAt:iso(t+330001),temperature:26});
    const s=store.summary('venue-01',t+330001);assert.equal(s.expired,1);assert.equal(s.matched,0);
  }finally{db.close();}
});
test('learning and offline forecasts are not recorded; flat baseline gain is not fabricated',()=>{
  const {db,store}=fixture();try{
    const a=prediction();a.metrics.temperature.forecast.state='learning';store.record(a);
    assert.equal(store.summary('venue-01',t).pending,0);
    a.metrics.temperature.forecast.state='ready';a.status='offline';store.record(a);
    assert.equal(store.summary('venue-01',t).pending,0);
    const b=prediction('persistence_baseline');b.metrics.temperature.forecast.estimate=24;
    store.record(b);store.observe({deviceId:'venue-01',receivedAt:iso(t+300000),temperature:24});
    assert.equal(store.summary('venue-01',t+300000).groups[0].improvementPercent,null);
  }finally{db.close();}
});
