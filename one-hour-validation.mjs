// Prospective validation for the experimental 60-minute temperature/RH forecast.
export class OneHourValidationStore {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS one_hour_forecast_validation (
      id INTEGER PRIMARY KEY,
      deviceId TEXT NOT NULL,
      sensor TEXT NOT NULL CHECK(sensor IN ('temperature','humidity')),
      issuedAt TEXT NOT NULL,
      targetAt TEXT NOT NULL,
      model TEXT NOT NULL,
      modelVersion TEXT NOT NULL,
      estimate REAL NOT NULL,
      baseline REAL NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','matched','expired')),
      actual REAL,
      matchedAt TEXT,
      UNIQUE(deviceId,sensor,issuedAt)
    );
    CREATE INDEX IF NOT EXISTS one_hour_validation_pending
      ON one_hour_forecast_validation(deviceId,state,targetAt);`);
    this.insert = db.prepare(`INSERT OR IGNORE INTO one_hour_forecast_validation
      (deviceId,sensor,issuedAt,targetAt,model,modelVersion,estimate,baseline)
      VALUES(?,?,?,?,?,?,?,?)`);
    this.pending = db.prepare(`SELECT * FROM one_hour_forecast_validation
      WHERE deviceId=? AND state='pending' AND targetAt<=?`);
    this.match = db.prepare(`UPDATE one_hour_forecast_validation
      SET state='matched',actual=?,matchedAt=? WHERE id=? AND state='pending'`);
    this.expire = db.prepare(`UPDATE one_hour_forecast_validation
      SET state='expired' WHERE id=? AND state='pending'`);
  }

  observe(reading) {
    if (!Number.isFinite(Date.parse(reading.receivedAt))) return;
    for (const forecast of this.pending.all(reading.deviceId, reading.receivedAt)) {
      const delay = Date.parse(reading.receivedAt) - Date.parse(forecast.targetAt);
      if (delay > 30_000) this.expire.run(forecast.id);
      else if (Number.isFinite(reading[forecast.sensor])) this.match.run(reading[forecast.sensor], reading.receivedAt, forecast.id);
    }
  }

  record(assessment) {
    if (!assessment?.deviceId || assessment.status === 'offline') return;
    for (const sensor of ['temperature', 'humidity']) {
      const metric = assessment.metrics[sensor];
      const forecast = metric?.forecast;
      if (forecast?.state !== 'ready' || !Number.isFinite(forecast.estimate) || !Number.isFinite(forecast.baselineEstimate)) continue;
      this.insert.run(assessment.deviceId, sensor, assessment.issuedAt, assessment.forecastFor,
        forecast.model || 'persistence_baseline', 'one-night-trend-v1', forecast.estimate, forecast.baselineEstimate);
    }
    this.db.exec(`DELETE FROM one_hour_forecast_validation
      WHERE id <= (SELECT MAX(id)-30000 FROM one_hour_forecast_validation)`);
  }

  summary(deviceId, now = Date.now()) {
    if (!deviceId) return {deviceId: null, horizonMinutes: 60, matched: 0, pending: 0, expired: 0, groups: [], recent: []};
    const cutoff = new Date(now - 30_000).toISOString();
    this.db.prepare(`UPDATE one_hour_forecast_validation SET state='expired'
      WHERE deviceId=? AND state='pending' AND targetAt<?`).run(deviceId, cutoff);
    const counts = Object.fromEntries(this.db.prepare(`SELECT state,COUNT(*) AS n
      FROM one_hour_forecast_validation WHERE deviceId=? GROUP BY state`).all(deviceId).map(row => [row.state, row.n]));
    const records = this.db.prepare(`SELECT * FROM one_hour_forecast_validation
      WHERE deviceId=? AND state='matched' ORDER BY id DESC LIMIT 3000`).all(deviceId);
    const grouped = new Map();
    for (const row of records) {
      const key = `${row.sensor}:${row.model}`;
      const group = grouped.get(key) || {sensor: row.sensor, model: row.model, count: 0,
        absoluteError: 0, squaredError: 0, bias: 0, baselineAbsoluteError: 0, baselineSquaredError: 0};
      const error = row.estimate - row.actual;
      const baselineError = row.baseline - row.actual;
      group.count++;
      group.absoluteError += Math.abs(error);
      group.squaredError += error ** 2;
      group.bias += error;
      group.baselineAbsoluteError += Math.abs(baselineError);
      group.baselineSquaredError += baselineError ** 2;
      grouped.set(key, group);
    }
    const groups = [...grouped.values()].map(group => {
      const mae = group.absoluteError / group.count;
      const baselineMae = group.baselineAbsoluteError / group.count;
      return {
        sensor: group.sensor, model: group.model, count: group.count,
        mae, rmse: Math.sqrt(group.squaredError / group.count), bias: group.bias / group.count,
        baselineMae, baselineRmse: Math.sqrt(group.baselineSquaredError / group.count),
        improvementPercent: baselineMae > 0 ? (baselineMae - mae) / baselineMae * 100 : null,
      };
    });
    return {
      deviceId, horizonMinutes: 60,
      matched: counts.matched || 0, pending: counts.pending || 0, expired: counts.expired || 0,
      groups, recent: records.slice(0, 12), evaluatedWindow: records.length,
      note: 'One-night experimental pilot. Forecasts overlap in time; results do not establish operational reliability.',
    };
  }

  export(deviceId) {
    return deviceId ? this.db.prepare(`SELECT * FROM one_hour_forecast_validation
      WHERE deviceId=? ORDER BY id`).all(deviceId) : [];
  }
}
