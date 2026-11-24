import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual, randomBytes, createHmac } from 'node:crypto';
import { ForecastEngine } from './forecast.mjs';
import { OneHourValidationStore } from './one-hour-validation.mjs';
import { ZONE, assessEnvironment } from './environment.mjs';
import { decideActuator } from './actuator.mjs';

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
export function createApp({deviceKey, dashboardPassword, dbPath=':memory:', secure=false}) {
  if (!deviceKey || !dashboardPassword) throw Error('Set DEVICE_API_KEY and DASHBOARD_PASSWORD');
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
    );`);
  const signingKey = randomBytes(32);
  const sign = value => createHmac('sha256',signingKey).update(value).digest('hex');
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
  const unreviewedMotionCount = db.prepare("SELECT COUNT(*) AS count FROM motion_events WHERE zoneId=? AND reviewState='new'");
  const expireStaleMotionEvents = db.prepare("UPDATE motion_events SET status='interrupted' WHERE status='active' AND lastSeenAt<?");
  const markThingSpeakImported = db.prepare('INSERT OR IGNORE INTO thingspeak_imports(entryId,importedAt) VALUES(?,?)');
  const forecastEngine = new ForecastEngine();
  const validation = new OneHourValidationStore(db);
  const thingSpeakChannelId = process.env.THINGSPEAK_CHANNEL_ID || '';
  const thingSpeakReadKey = process.env.THINGSPEAK_READ_API_KEY || '';
  const actuatorApiKey = process.env.ACTUATOR_API_KEY || '';
  let redActuatorLatched = false;
  let thingSpeakCache = null;
  let thingSpeakCachedAt = 0;
  const recordMotion = ({deviceId, receivedAt, motion}) => {
    let activeEvent=activeMotionEvent.get(deviceId);
    if(activeEvent && Date.parse(receivedAt)-Date.parse(activeEvent.lastSeenAt)>45_000) {
      interruptMotionEvent.run(activeEvent.eventId);
      activeEvent=null;
    }
    if(motion===true) {
      if(activeEvent) updateMotionEvent.run(receivedAt,activeEvent.eventId);
      else insertMotionEvent.run(deviceId,deviceId==='venue-01'?ZONE.zoneId:'unmapped',receivedAt,receivedAt);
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
    endpoint.searchParams.set('results', '1000');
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
    const unreviewed = Number(unreviewedMotionCount.get(ZONE.zoneId)?.count || 0) > 0;
    const decision = decideActuator(latest, { unreviewedMotion: unreviewed, redLatched: redActuatorLatched });
    redActuatorLatched = decision.redLatched;
    return { ...decision, issuedAt: new Date().toISOString(), validForMs: 20_000 };
  };
  let loginWindow = Date.now(), loginAttempts = 0;
  const body = async req => { let data=''; for await (const chunk of req) { data+=chunk; if(Buffer.byteLength(data)>4096) throw Error('Request too large'); } return JSON.parse(data); };
  const server = http.createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    const url=new URL(req.url,'http://localhost');
    const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('session='))?.slice(8)||'';
    const [expiry,signature]=cookie.split('.');
    const loggedIn=Number(expiry)>Date.now() && equal(signature,sign(expiry));
    try {
      if(req.method==='GET' && url.pathname==='/health') return send(200,{status:'ok'});
      if(req.method==='POST' && url.pathname==='/api/login') {
        if(Date.now()-loginWindow>60000){loginWindow=Date.now();loginAttempts=0;}
        if(++loginAttempts>20){res.setHeader('Retry-After','60');return send(429,{error:'Too many sign-in attempts. Try again in a minute.'});}
        const input=await body(req);
        if(!equal(input.password,dashboardPassword)) return send(401,{error:'Incorrect password'});
        const expires=String(Date.now()+8*60*60*1000);
        res.setHeader('Set-Cookie',`session=${expires}.${sign(expires)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure?'; Secure':''}`);
        return send(200,{ok:true});
      }
      if(req.method==='POST' && url.pathname==='/api/logout') {
        res.setHeader('Set-Cookie','session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return send(200,{ok:true});
      }
      if(req.method==='POST' && url.pathname==='/api/readings') {
        if(!equal(req.headers['x-api-key'],deviceKey)) return send(401,{error:'Invalid device key'});
        const x=validateReading(await body(req));
        const receivedAt=new Date().toISOString();
        insert.run(receivedAt,x.deviceId,x.temperature,x.humidity,x.mqRaw,x.motion===null?null:Number(x.motion));
        recordMotion({...x,receivedAt});
        db.exec('DELETE FROM readings WHERE id <= (SELECT MAX(id)-100000 FROM readings)');
        validation.observe({...x,receivedAt});
        validation.record(assessment()); // Log before any future measurement exists.
        return send(201,{ok:true,receivedAt});
      }
      if(req.method==='GET' && url.pathname==='/api/readings') {
        if(!loggedIn) return send(401,{error:'Please sign in'});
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
              source: 'ThingSpeak',
              sourceStatus: cloud.status,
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
                source: 'ThingSpeak',
                sourceStatus: 'stale',
                channelId: thingSpeakChannelId,
              });
            }
            return send(502,{error:'ThingSpeak data is temporarily unavailable'});
          }
        }
        const latest=latestReading.get();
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
        });
      }
      if(req.method==='GET' && url.pathname==='/api/events' && url.searchParams.get('type')==='motion') {
        if(!loggedIn) return send(401,{error:'Please sign in'});
        expireStaleMotionEvents.run(new Date(Date.now()-45_000).toISOString());
        const limit=Math.max(1,Math.min(100,Number(url.searchParams.get('limit'))||50));
        return send(200,{events:recentMotionEvents.all(ZONE.zoneId,Math.floor(limit)),zone:ZONE,
          note:'PIR motion intervals require NOC review. They do not identify a person or confirm unauthorized access.'});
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
      const reviewMatch=req.method==='POST' && url.pathname.match(/^\/api\/events\/(\d+)\/review$/);
      if(reviewMatch) {
        if(!loggedIn) return send(401,{error:'Please sign in'});
        const eventId=Number(reviewMatch[1]);
        if(!findMotionEvent.get(eventId)) return send(404,{error:'Motion event not found'});
        const reviewedAt=new Date().toISOString();
        reviewMotionEvent.run(reviewedAt,eventId);
        return send(200,{ok:true,eventId,reviewState:'reviewed',reviewedAt});
      }
      if(req.method==='GET' && url.pathname==='/api/validation/export') {
        if(!loggedIn)return send(401,{error:'Please sign in'});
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
  server.requestTimeout=10000;
  server.headersTimeout=10000;
  return server;
}
if(process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]) {
  const server=createApp({deviceKey:process.env.DEVICE_API_KEY,dashboardPassword:process.env.DASHBOARD_PASSWORD,dbPath:process.env.DB_PATH||join(root,'data/readings.sqlite'),secure:process.env.NODE_ENV==='production'});
  server.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>console.log('Data centre NOC monitor listening'));
}

