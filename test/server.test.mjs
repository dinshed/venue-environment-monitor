import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
test('authenticated ingestion, validation, private history and session login',async()=>{
  const app=createApp({deviceKey:'device-test-secret',dashboardPassword:'viewer-test-secret'});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.address().port}`;
  try{
    const upload=(data,key='device-test-secret')=>fetch(base+'/api/readings',{method:'POST',headers:{'Content-Type':'application/json','X-API-Key':key},body:JSON.stringify(data)});
    const sample={deviceId:'venue-01',temperature:24.5,humidity:60,mqRaw:320,motion:true};
    assert.equal((await fetch(base+'/api/readings')).status,401);
    assert.equal((await fetch(base+'/api/validation/export')).status,401);
    assert.equal((await upload(sample,'wrong')).status,401);
    assert.equal((await upload({...sample,humidity:101})).status,400);
    assert.equal((await upload({...sample,mqRaw:3.2})).status,400);
    assert.equal((await upload(sample)).status,201);
    assert.equal((await upload({...sample,temperature:null,humidity:null,mqRaw:null,motion:null})).status,201);
    const login=await fetch(base+'/api/login',{method:'POST',body:JSON.stringify({password:'viewer-test-secret'})});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    const history=await (await fetch(base+'/api/readings',{headers:{Cookie:cookie}})).json();
    assert.equal(history.readings.length,2);assert.equal(history.readings[0].motion,true);assert.equal(history.readings[1].mqRaw,null);
    assert.deepEqual(history.assessment.thresholds,{temperature:25,humidity:48,mqRaw:156});
    assert.equal(history.assessment.horizonMinutes,5);
    assert.equal(history.assessment.metrics.temperature.status,'missing');
    assert.equal(history.validation.matched,0);
    assert.deepEqual(history.validation.groups,[]);
    const exported=await fetch(base+'/api/validation/export',{headers:{Cookie:cookie}});
    assert.equal(exported.status,200);assert.match(exported.headers.get('content-disposition'),/attachment/);
    assert.deepEqual((await exported.json()).forecasts,[]);
    assert.equal((await fetch(base+'/api/readings',{headers:{Cookie:cookie+'tampered'}})).status,401);
    assert.equal((await fetch(base+'/')).status,200);
    assert.equal((await fetch(base+'/../server.mjs')).status,404);
  }finally{await new Promise(resolve=>app.close(resolve));}
});
