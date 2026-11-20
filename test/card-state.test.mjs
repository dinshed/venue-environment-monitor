import test from 'node:test';
import assert from 'node:assert/strict';
import {cardState} from '../public/card-state.js';
const metric=(current,estimate,threshold=25)=>({current,threshold,forecast:{state:'ready',estimate}});
test('threshold equality and exceedance colour both cards red before ratio checks',()=>{
  for(const m of [metric(25,10),metric(26,26),metric(48,20,48),metric(156,70,156)]){
    assert.equal(cardState(m).actual,'red');assert.equal(cardState(m).forecast,'red');
  }
  assert.equal(cardState({current:25,threshold:25,forecast:{state:'learning'}}).forecast,'red');
});
test('literal 50 percent rule includes equality and colours both cards amber',()=>{
  for(const value of [10,9.9])assert.equal(cardState(metric(20,value)).forecast,'amber');
  assert.equal(cardState(metric(20,10)).actual,'amber');
  assert.equal(cardState(metric(20,10.01)).forecast,'green');
  assert.equal(cardState(metric(20,21)).actual,'green');
});
test('missing or stale data is neutral and a learning forecast is never green',()=>{
  assert.equal(cardState(metric(null,10)).actual,'neutral');
  assert.equal(cardState(metric(26,10),true).actual,'neutral');
  assert.equal(cardState({current:20,threshold:25,forecast:{state:'learning'}}).forecast,'neutral');
});
