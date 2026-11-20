import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual, randomBytes, createHmac } from 'node:crypto';
import { ForecastEngine } from './forecast.mjs';
import { ValidationStore } from './validation.mjs';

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
  db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS readings(id INTEGER PRIMARY KEY, receivedAt TEXT NOT NULL, deviceId TEXT NOT NULL, temperature REAL, humidity REAL, mqRaw INTEGER, motion INTEGER);`);
  const signingKey = randomBytes(32);
  const sign = value => createHmac('sha256',signingKey).update(value).digest('hex');
  const insert = db.prepare('INSERT INTO readings(receivedAt,deviceId,temperature,humidity,mqRaw,motion) VALUES(?,?,?,?,?,?)');
  const recent = db.prepare('SELECT * FROM readings ORDER BY id DESC LIMIT ?');
  const forDevice = db.prepare('SELECT * FROM readings WHERE deviceId=? ORDER BY id DESC LIMIT 1500');
  const latestDevice = db.prepare('SELECT deviceId FROM readings ORDER BY id DESC LIMIT 1');
  const forecastEngine = new ForecastEngine();
  const validation = new ValidationStore(db);
  const assessment = () => {
    const device=latestDevice.get()?.deviceId;
    return forecastEngine.assess(device?forDevice.all(device).reverse():[]);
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
        db.exec('DELETE FROM readings WHERE id <= (SELECT MAX(id)-100000 FROM readings)');
        validation.observe({...x,receivedAt});
        validation.record(assessment()); // Log before any future measurement exists.
        return send(201,{ok:true,receivedAt});
      }
      if(req.method==='GET' && url.pathname==='/api/readings') {
        if(!loggedIn) return send(401,{error:'Please sign in'});
        const limit=Math.max(1,Math.min(1000,Number(url.searchParams.get('limit'))||300));
        return send(200,{readings:recent.all(Math.floor(limit)).reverse().map(x=>({...x,motion:x.motion===null?null:Boolean(x.motion)})),assessment:assessment(),validation:validation.summary(latestDevice.get()?.deviceId)});
      }
      if(req.method==='GET' && url.pathname==='/api/validation/export') {
        if(!loggedIn)return send(401,{error:'Please sign in'});
        res.setHeader('Content-Disposition','attachment; filename="venue-forecast-validation.json"');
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
  server.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>console.log('Venue monitor listening'));
}
