// Prospective evaluation: save a forecast before its future outcome is known.
export class ValidationStore {
  constructor(db){
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS forecast_validation (
      id INTEGER PRIMARY KEY, deviceId TEXT NOT NULL, sensor TEXT NOT NULL,
      issuedAt TEXT NOT NULL, targetAt TEXT NOT NULL, model TEXT NOT NULL,
      estimate REAL NOT NULL, baseline REAL NOT NULL, lower REAL NOT NULL, upper REAL NOT NULL,
      threshold REAL NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
      actual REAL, matchedAt TEXT, modelVersion TEXT NOT NULL DEFAULT 'ridge-v1',
      UNIQUE(deviceId,sensor,issuedAt));
      CREATE INDEX IF NOT EXISTS validation_pending ON forecast_validation(deviceId,state,targetAt);`);
    this.insert=db.prepare(`INSERT OR IGNORE INTO forecast_validation
      (deviceId,sensor,issuedAt,targetAt,model,estimate,baseline,lower,upper,threshold)
      VALUES(?,?,?,?,?,?,?,?,?,?)`);
    this.pending=db.prepare(`SELECT * FROM forecast_validation WHERE deviceId=? AND state='pending' AND targetAt<=?`);
    this.match=db.prepare(`UPDATE forecast_validation SET state='matched',actual=?,matchedAt=? WHERE id=? AND state='pending'`);
    this.expire=db.prepare(`UPDATE forecast_validation SET state='expired' WHERE id=? AND state='pending'`);
  }
  observe(reading){
    const time=Date.parse(reading.receivedAt);
    if(!Number.isFinite(time))return;
    for(const forecast of this.pending.all(reading.deviceId,reading.receivedAt)){
      // Match the first valid value at/after +5 min, allowing at most 30 s delay.
      if(time-Date.parse(forecast.targetAt)>30000)this.expire.run(forecast.id);
      else if(Number.isFinite(reading[forecast.sensor]))this.match.run(reading[forecast.sensor],reading.receivedAt,forecast.id);
    }
  }
  record(assessment){
    if(!assessment?.deviceId || assessment.status==='offline')return;
    for(const [sensor,m] of Object.entries(assessment.metrics)){
      const f=m.forecast;
      if(f.state!=='ready' || !Number.isFinite(m.current) || ![f.estimate,f.lower,f.upper].every(Number.isFinite))continue;
      this.insert.run(assessment.deviceId,sensor,assessment.asOf,assessment.forecastFor,f.model,f.estimate,m.current,f.lower,f.upper,m.threshold);
    }
    this.db.exec('DELETE FROM forecast_validation WHERE id <= (SELECT MAX(id)-30000 FROM forecast_validation)');
  }
  summary(deviceId,now=Date.now()){
    if(!deviceId)return {deviceId:null,matched:0,pending:0,expired:0,groups:[],recent:[]};
    const cutoff=new Date(now-30000).toISOString();
    this.db.prepare(`UPDATE forecast_validation SET state='expired' WHERE deviceId=? AND state='pending' AND targetAt<?`).run(deviceId,cutoff);
    const counts=Object.fromEntries(this.db.prepare(`SELECT state,COUNT(*) AS n FROM forecast_validation WHERE deviceId=? GROUP BY state`).all(deviceId).map(r=>[r.state,r.n]));
    const rows=this.db.prepare(`SELECT * FROM forecast_validation WHERE deviceId=? AND state='matched' ORDER BY id DESC LIMIT 3000`).all(deviceId);
    const grouped=new Map();
    for(const row of rows){
      const key=row.sensor+':'+row.model;
      const group=grouped.get(key)||{sensor:row.sensor,model:row.model,count:0,error:0,baselineError:0,withinBand:0};
      group.count++;group.error+=Math.abs(row.estimate-row.actual);group.baselineError+=Math.abs(row.baseline-row.actual);
      group.withinBand+=Number(row.actual>=row.lower && row.actual<=row.upper);grouped.set(key,group);
    }
    const groups=[...grouped.values()].map(g=>{
      const mae=g.error/g.count,baselineMae=g.baselineError/g.count;
      return {sensor:g.sensor,model:g.model,count:g.count,mae,baselineMae,
        improvementPercent:baselineMae>0?(baselineMae-mae)/baselineMae*100:null,
        empiricalCoverage:g.withinBand/g.count};
    });
    return {deviceId,matched:counts.matched||0,pending:counts.pending||0,expired:counts.expired||0,
      groups,recent:rows.slice(0,9),evaluatedWindow:rows.length,
      note:'Saved before outcomes arrived. Pilot results from the latest 3000 matched forecasts; samples overlap in time. Not a safety validation.'};
  }
  export(deviceId){
    return deviceId?this.db.prepare('SELECT * FROM forecast_validation WHERE deviceId=? ORDER BY id').all(deviceId):[];
  }
}
