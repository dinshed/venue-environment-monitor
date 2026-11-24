import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { ForecastEngine } from './forecast.mjs';
import { OneHourValidationStore } from './one-hour-validation.mjs';
import { ZONE, SENSOR_STALE_MS, assessEnvironment } from './environment.mjs';
import { decideActuator } from './actuator.mjs';
import { evaluateEnvironmentalAlerts } from './environment-alerts.mjs';
import { createAlertEmailer } from './alert-email.mjs';

const root = dirname(fileURLToPath(import.meta.url));
export function validateReading(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('JSON object required');
  const ranges = { temperature: [-40,80], humidity: [0,100], mqRaw: [0,1023] };
  for (const [key,[min,max]] of Object.entries(ranges)) {
    if (x[key] !== null && (typeof x[key] !== 'number' || !Number.isFinite(x[key]) || x[key] < min || x[key] > max)) throw Error(`Invalid ${key}`);
  }
  if (x.mqRaw !== null && !Number.isInteger(x.mqRaw)) throw Error('mqRaw must be an integer');
  if (typeof x.motion !== 'boolean' && x.motion !== null) throw Error('Invalid motion');
  if (typeof x.deviceId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(x.deviceId)) throw Error('Invalid deviceId');
  return {deviceId:x.deviceId,temperature:x.temperature,humidity:x.humidity,mqRaw:x.mqRaw,motion:x.motion};
}
const equal = (a,b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
export function createApp({deviceKey, dbPath=':memory:'}) {
  if (!deviceKey) throw Error('Set DEVICE_API_KEY');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath),{recursive:true});
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS readings(id INTEGER PRIMARY KEY, receivedAt TEXT NOT NULL, deviceId TEXT NOT NULL, temperature REAL, humidity REAL, mqRaw INTEGER, motion INTEGER);
    CREATE TABLE IF NOT EXISTS motion_events(
      eventId INTEGER PRIMARY KEY,
      deviceId TEXT NOT NULL,
      zoneId TEXT NOT NULL,
      firstSeenAt TEXT NOT NULL,
      lastSeenAt TEXT NOT NULL,
      clearedAt TEXT,
      status TEXT NOT NULL CHECK(status IN ('active','cleared','interrupted')),
      reviewState TEXT NOT NULL DEFAULT 'new' CHECK(reviewState IN ('new','reviewed')),
      reviewedAt TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_motion_event_per_device
      ON motion_events(deviceId) WHERE status='active';
    CREATE TABLE IF NOT EXISTS thingspeak_imports(
      entryId INTEGER PRIMARY KEY,
      importedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS environment_alerts(
      alertId INTEGER PRIMARY KEY,
      alertKey TEXT NOT NULL,
      sensor TEXT NOT NULL,
      parameter TEXT NOT NULL,
      direction TEXT NOT NULL,
      value REAL NOT NULL,
      threshold REAL NOT NULL,
      unit TEXT NOT NULL,
      recommendation TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active','cleared')),
      detectedAt TEXT NOT NULL,
      clearedAt TEXT,
      acknowledgedAt TEXT
    );`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_active_environment_alert_per_key ON environment_alerts(alertKey) WHERE status='active'");
  const insert = db.prepare('INSERT INTO readings(receivedAt,deviceId,temperature,humidity,mqRaw,motion) VALUES(?,?,?,?,?,?)');
  const recent = db.prepare('SELECT * FROM readings ORDER BY id DESC LIMIT ?');
  const forDevice = db.prepare('SELECT * FROM readings WHERE deviceId=? ORDER BY id DESC LIMIT 6000');
  const latestDevice = db.prepare('SELECT deviceId FROM readings ORDER BY id DESC LIMIT 1');
  const latestReading = db.prepare('SELECT * FROM readings ORDER BY id DESC LIMIT 1');
  const activeMotionEvent = db.prepare("SELECT eventId,lastSeenAt FROM motion_events WHERE deviceId=? AND status='active' LIMIT 1");
  const insertMotionEvent = db.prepare(`INSERT INTO motion_events(deviceId,zoneId,firstSeenAt,lastSeenAt,status)
    VALUES(?,?,?,?, 'active')`);
  const updateMotionEvent = db.prepare("UPDATE motion_events SET lastSeenAt=? WHERE eventId=? AND status='active'");
  const closeMotionEvent = db.prepare("UPDATE motion_events SET lastSeenAt=?,clearedAt=?,status='cleared' WHERE eventId=? AND status='active'");
  const interruptMotionEvent = db.prepare("UPDATE motion_events SET status='interrupted' WHERE eventId=? AND status='active'");
  const recentMotionEvents = db.prepare('SELECT * FROM motion_events WHERE zoneId=? ORDER BY eventId DESC LIMIT ?');
  const findMotionEvent = db.prepare('SELECT eventId FROM motion_events WHERE eventId=?');
  const reviewMotionEvent = db.prepare("UPDATE motion_events SET reviewState='reviewed',reviewedAt=? WHERE eventId=?");
  const expireStaleMotionEvents = db.prepare("UPDATE motion_events SET status='interrupted' WHERE status='active' AND lastSeenAt<?");
  const activeEnvironmentAlerts = db.prepare("SELECT * FROM environment_alerts WHERE status='active' ORDER BY detectedAt DESC, alertId DESC");
  const activeEnvironmentAlert = db.prepare("SELECT alertId FROM environment_alerts WHERE alertKey=? AND status='active' LIMIT 1");
  const insertEnvironmentAlert = db.prepare(`INSERT INTO environment_alerts(alertKey,sensor,parameter,direction,value,threshold,unit,recommendation,status,detectedAt)
    VALUES(?,?,?,?,?,?,?,?, 'active',?)`);
  const updateEnvironmentAlert = db.prepare(`UPDATE environment_alerts SET value=?,threshold=?,unit=?,recommendation=? WHERE alertId=? AND status='active'`);
  const closeEnvironmentAlert = db.prepare("UPDATE environment_alerts SET status='cleared',clearedAt=? WHERE alertId=? AND status='active'");
  const acknowledgeEnvironmentAlert = db.prepare("UPDATE environment_alerts SET acknowledgedAt=? WHERE alertId=? AND status='active' AND acknowledgedAt IS NULL");
  const markThingSpeakImported = db.prepare('INSERT OR IGNORE INTO thingspeak_imports(entryId,importedAt) VALUES(?,?)');
  const forecastEngine = new ForecastEngine();
  const validation = new OneHourValidationStore(db);
  const alertEmail = createAlertEmailer(db);
  const thingSpeakChannelId = process.env.THINGSPEAK_CHANNEL_ID || '';
  const thingSpeakReadKey = process.env.THINGSPEAK_READ_API_KEY || '';
  const actuatorApiKey = process.env.ACTUATOR_API_KEY || '';
  let thingSpeakCache = null;
  let thingSpeakCachedAt = 0;
  const syncEnvironmentalAlerts = reading => {
    if (!reading) return;
    const {alerts, evaluated} = evaluateEnvironmentalAlerts(reading);
    const activeByKey = new Map(alerts.map(alert => [alert.key, alert]));
    const now = new Date().toISOString();
    for (const current of activeEnvironmentAlerts.all()) {
      if (evaluated.includes(current.sensor) && !activeByKey.has(current.alertKey)) closeEnvironmentAlert.run(reading.receivedAt || now, current.alertId);
    }
    for (const alert of alerts) {
      const existing = activeEnvironmentAlert.get(alert.key);
      if (existing) updateEnvironmentAlert.run(alert.value, alert.threshold, alert.unit, alert.recommendation, existing.alertId);
      else {
        const result = insertEnvironmentAlert.run(alert.key, alert.key.startsWith('temperature_') ? 'temperature' : alert.key === 'humidity_high' ? 'humidity' : 'mqRaw',
          alert.parameter, alert.direction, alert.value, alert.threshold, alert.unit, alert.recommendation, reading.receivedAt || now);
        const value = Number(alert.value).toFixed(alert.unit === 'ADC count' ? 0 : 1);
        const threshold = Number(alert.threshold).toFixed(alert.unit === 'ADC count' ? 0 : 1);
        alertEmail.enqueue(`environment:${result.lastInsertRowid}`, {
          subject: `Data Centre NOC alert: ${alert.parameter} limit crossed`,
          text: `An environmental threshold was crossed in ${ZONE.name}.\n\n${alert.parameter}: ${value} ${alert.unit}; limit: ${threshold} ${alert.unit}.\n\nRecommended action: ${alert.recommendation}\n\nDetected: ${reading.receivedAt || now}`,
        });
      }
    }
  };
  const recordMotion = ({deviceId, receivedAt, motion}) => {
    let activeEvent=activeMotionEvent.get(deviceId);
    if(activeEvent && Date.parse(receivedAt)-Date.parse(activeEvent.lastSeenAt)>45_000) {
      interruptMotionEvent.run(activeEvent.eventId);
      activeEvent=null;
    }
    if(motion===true) {
      if(activeEvent) updateMotionEvent.run(receivedAt,activeEvent.eventId);
      else {
        const result = insertMotionEvent.run(deviceId,deviceId==='venue-01'?ZONE.zoneId:'unmapped',receivedAt,receivedAt);
        alertEmail.enqueue(`motion:${result.lastInsertRowid}`, {
          subject: `Data Centre NOC review: motion detected in ${ZONE.name}`,
          text: `The PIR sensor detected motion in ${ZONE.name} at ${receivedAt}. Review the motion event in the dashboard. The sensor does not identify a person or confirm unauthorized access.`,
        });
      }
    } else if(activeEvent && motion===false) {
      closeMotionEvent.run(receivedAt,receivedAt,activeEvent.eventId);
    } else if(activeEvent && motion===null) {
      interruptMotionEvent.run(activeEvent.eventId);
    }
  };
  const ingestThingSpeakReadings = rows => {
    for (const reading of rows) {
      const entryId = Number(reading.id);
      if (!Number.isSafeInteger(entryId)) continue;
      const inserted = markThingSpeakImported.run(entryId, new Date().toISOString());
      if (!inserted.changes) continue;
      insert.run(reading.receivedAt, reading.deviceId, reading.temperature, reading.humidity,
        reading.mqRaw, reading.motion === null ? null : Number(reading.motion));
      recordMotion(reading);
      validation.observe(reading);
      const history = forDevice.all(reading.deviceId).reverse();
      validation.record(forecastEngine.assess(history, Date.parse(reading.receivedAt)));
    }
    syncEnvironmentalAlerts(rows.at(-1));
    db.exec('DELETE FROM readings WHERE id <= (SELECT MAX(id)-100000 FROM readings)');
  };
  const readThingSpeak = async () => {
    if (!/^\d{1,20}$/.test(thingSpeakChannelId) || !thingSpeakReadKey) {
      throw Error('ThingSpeak read proxy is not configured');
    }
    if (thingSpeakCache && Date.now() - thingSpeakCachedAt < 10_000) {
      return {readings: thingSpeakCache, status: 'live'};
    }
    const endpoint = new URL(`https://api.thingspeak.com/channels/${thingSpeakChannelId}/feeds.json`);
    endpoint.searchParams.set('api_key', thingSpeakReadKey);
    // ThingSpeak caches feed responses with >100 entries for up to five minutes.
    // Keep this at 100 or fewer so the dashboard receives current records.
    endpoint.searchParams.set('results', '100');
    const response = await fetch(endpoint, {signal: AbortSignal.timeout(8_000)});
    if (!response.ok) throw Error(`ThingSpeak returned HTTP ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload.feeds)) throw Error('ThingSpeak response did not contain feeds');
    const readings = payload.feeds.map(feed => {
      const number = value => value === null || value === undefined || value === '' ? null : Number(value);
      const bounded = (value, min, max) => Number.isFinite(value) && value >= min && value <= max ? value : null;
      const temperature = bounded(number(feed.field1), -40, 80);
      const humidity = bounded(number(feed.field2), 0, 100);
      const mqRaw = bounded(number(feed.field3), 0, 1023);
      const pir = number(feed.field4);
      const receivedAt = typeof feed.created_at === 'string' && Number.isFinite(Date.parse(feed.created_at))
        ? new Date(feed.created_at).toISOString() : null;
      return {
        id: feed.entry_id,
        receivedAt,
        deviceId: 'venue-01',
        zoneId: ZONE.zoneId,
        temperature,
        humidity,
        mqRaw: Number.isInteger(mqRaw) ? mqRaw : null,
        motion: pir === 0 ? false : pir === 1 ? true : null,
      };
    }).filter(reading => reading.receivedAt).sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
    ingestThingSpeakReadings(readings);
    thingSpeakCache = readings;
    thingSpeakCachedAt = Date.now();
    return {readings: thingSpeakCache, status: 'live'};
  };
  const assessment = () => {
    const device=latestDevice.get()?.deviceId;
    return forecastEngine.assess(device?forDevice.all(device).reverse():[]);
  };
  const actuatorCommand = readings => {
    const latest = readings.at(-1) || null;
    const forecast = forecastEngine.assess(readings);
    const command = { ...decideActuator(latest, { forecast }), issuedAt: new Date().toISOString(), validForMs: 20_000 };
    const hour = Math.floor(Date.now() / 3_600_000);
    for (const warning of command.warnings || []) {
      const source = warning.source === 'prediction' ? 'one-hour prediction' : 'current reading';
      alertEmail.enqueue(`warning:${warning.parameter}:${warning.direction}:${warning.threshold}:${hour}`, {
        subject: `Data Centre NOC warning: ${warning.parameter} approaching limit`,
        text: `${warning.parameter} is approaching its configured ${warning.direction} limit in ${ZONE.name}.\n\n${source}: ${Number(warning.value).toFixed(warning.unit === 'ADC count' ? 0 : 1)} ${warning.unit}; limit: ${Number(warning.threshold).toFixed(warning.unit === 'ADC count' ? 0 : 1)} ${warning.unit}.\n\nRecommended action: ${warning.recommendation}\n\nReview the dashboard for current conditions and follow-up readings.`,
      });
    }
    return command;
  };
  const body = async req => { let data=''; for await (const chunk of req) { data+=chunk; if(Buffer.byteLength(data)>4096) throw Error('Request too large'); } return JSON.parse(data); };
  const server = http.createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    const url=new URL(req.url,'http://localhost');
    try {
      if(req.method==='GET' && url.pathname==='/health') return send(200,{status:'ok'});
      if(req.method==='POST' && url.pathname==='/api/readings') {
        if(!equal(req.headers['x-api-key'],deviceKey)) return send(401,{error:'Invalid device key'});
        const x=validateReading(await body(req));
        const receivedAt=new Date().toISOString();
        insert.run(receivedAt,x.deviceId,x.temperature,x.humidity,x.mqRaw,x.motion===null?null:Number(x.motion));
        recordMotion({...x,receivedAt});
        syncEnvironmentalAlerts({...x,receivedAt});
        db.exec('DELETE FROM readings WHERE id <= (SELECT MAX(id)-100000 FROM readings)');
        validation.observe({...x,receivedAt});
        validation.record(assessment()); // Log before any future measurement exists.
        return send(201,{ok:true,receivedAt});
      }
      if(req.method==='GET' && url.pathname==='/api/readings') {
        const limit=Math.max(1,Math.min(1000,Number(url.searchParams.get('limit'))||300));
        if (thingSpeakChannelId) {
          try {
            const cloud = await readThingSpeak();
            const readings = cloud.readings.slice(-limit);
            const latest = readings.at(-1) || null;
            return send(200, {
              readings,
              zone: ZONE,
              environment: assessEnvironment(latest),
              forecast: forecastEngine.assess(cloud.readings),
              validation: validation.summary('venue-01'),
              actuator: actuatorCommand(cloud.readings),
              alerts: activeEnvironmentAlerts.all(),
              source: 'ThingSpeak',
              sourceStatus: cloud.status,
              freshnessMs: SENSOR_STALE_MS,
              channelId: thingSpeakChannelId,
            });
          } catch {
            if (thingSpeakCache) {
              const readings = thingSpeakCache.slice(-limit);
              const latest = readings.at(-1) || null;
              return send(200, {
                readings,
                zone: ZONE,
                environment: assessEnvironment(latest),
                forecast: forecastEngine.assess(thingSpeakCache),
                validation: validation.summary('venue-01'),
                actuator: actuatorCommand(thingSpeakCache),
                alerts: activeEnvironmentAlerts.all(),
                source: 'ThingSpeak',
                sourceStatus: 'stale',
                freshnessMs: SENSOR_STALE_MS,
                channelId: thingSpeakChannelId,
              });
            }
            return send(502,{error:'ThingSpeak data is temporarily unavailable'});
          }
        }
        const latest=latestReading.get();
        syncEnvironmentalAlerts(latest);
        const knownZone=!latest || latest.deviceId==='venue-01' ? ZONE : null;
        const readings=recent.all(Math.floor(limit)).reverse().map(x=>({...x,
          zoneId:x.deviceId==='venue-01'?ZONE.zoneId:null,
          motion:x.motion===null?null:Boolean(x.motion)}));
        return send(200,{
          readings,
          zone:knownZone||{zoneId:'unmapped',name:'Unmapped device',profileId:null},
          environment:knownZone?assessEnvironment(latest):{status:'unmapped',metrics:{}},
          forecast:assessment(),
          validation:validation.summary(latestDevice.get()?.deviceId),
          actuator:actuatorCommand(readings),
          alerts:activeEnvironmentAlerts.all(),
        });
      }
      if(req.method==='GET' && url.pathname==='/api/events' && url.searchParams.get('type')==='motion') {
        expireStaleMotionEvents.run(new Date(Date.now()-45_000).toISOString());
        const limit=Math.max(1,Math.min(100,Number(url.searchParams.get('limit'))||50));
        return send(200,{events:recentMotionEvents.all(ZONE.zoneId,Math.floor(limit)),zone:ZONE,
          note:'PIR motion intervals require NOC review. They do not identify a person or confirm unauthorized access.'});
      }
      const clearAlertMatch=req.method==='POST' && url.pathname.match(/^\/api\/alerts\/(\d+)\/clear$/);
      if(clearAlertMatch) {
        const alertId=Number(clearAlertMatch[1]);
        const acknowledgedAt=new Date().toISOString();
        const result=acknowledgeEnvironmentAlert.run(acknowledgedAt,alertId);
        if (!result.changes) return send(409,{error:'Alert is already cleared or acknowledged'});
        return send(200,{ok:true,alertId,acknowledgedAt});
      }
      const reviewMatch=req.method==='POST' && url.pathname.match(/^\/api\/events\/(\d+)\/review$/);
      if(reviewMatch) {
        const eventId=Number(reviewMatch[1]);
        if (!findMotionEvent.get(eventId)) return send(404,{error:'Motion event not found'});
        const reviewedAt=new Date().toISOString();
        reviewMotionEvent.run(reviewedAt,eventId);
        return send(200,{ok:true,eventId,reviewedAt});
      }
      if(req.method==='GET' && url.pathname==='/api/device/actuator') {
        if(!actuatorApiKey || !equal(req.headers['x-actuator-key'],actuatorApiKey)) return send(401,{error:'Invalid actuator key'});
        try {
          const cloud = await readThingSpeak();
          return send(200,{sourceStatus:cloud.status,command:actuatorCommand(cloud.readings)});
        } catch {
          return send(503,{error:'Actuator decision unavailable; use local amber review fallback'});
        }
      }
      if(req.method==='GET' && url.pathname==='/api/validation/export') {
        res.setHeader('Content-Disposition','attachment; filename="datacentre-one-hour-validation.json"');
        const device=latestDevice.get()?.deviceId;
        return send(200,{exportedAt:new Date().toISOString(),summary:validation.summary(device),forecasts:validation.export(device)});
      }
      const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/card-state.js':['card-state.js','text/javascript'],'/style.css':['style.css','text/css']};
      if(req.method==='GET' && files[url.pathname]) {
        const [file,type]=files[url.pathname];res.writeHead(200,{'Content-Type':type});return res.end(readFileSync(join(root,'public',file)));
      }
      send(404,{error:'Not found'});
    } catch(error) { send(400,{error:error.message==='Request too large'?'Request too large':'Invalid request data'}); }
  });
  server.on('close',()=>db.close());
  const emailRetry = setInterval(() => { void alertEmail.flush(); }, 60_000);
  emailRetry.unref();
  server.on('close',()=>clearInterval(emailRetry));
  server.requestTimeout=10000;
  server.headersTimeout=10000;
  return server;
}
if(process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]) {
  const server=createApp({deviceKey:process.env.DEVICE_API_KEY,dbPath:process.env.DB_PATH||join(root,'data/readings.sqlite')});
  server.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>console.log('Data centre NOC monitor listening'));
}
