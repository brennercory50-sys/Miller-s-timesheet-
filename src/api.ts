import Fastify,{FastifyRequest,FastifyReply} from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import {readFile,readdir} from 'node:fs/promises';
import type {Pool,PoolClient} from 'pg';
import {resolve} from 'node:path';
import {z,ZodError} from 'zod';
import {Actor,HttpError,digest,validPin,newSession,setSession,sessionActor,requireCrewAccess,requireWeekAccess,verifyMagic,codeHash} from './auth';
import {Day,State,assertTransition,classify,completedWeek,late,monday,shift,localStamp,validateDays,sumUnits,availablePto} from './domain';
import {tx} from './db';
import {MessageProvider,issueMagic,issueCode} from './messages';

type Config={secret:string;origin:string;secure:boolean;serveUi:boolean};
type Worker={id:string;display_name:string;role:string;department:string;language:string;hired_on:string;inactive_on:string|null};
const idSchema=z.string().regex(/^MS-[0-9]{3,}$/);
const daySchema=z.object({date:z.string(),workUnits:z.number().int().min(0).max(2),ptoUnits:z.number().int().min(0).max(2),minutes:z.number().int().min(0).max(1440).nullable().optional()}).strict();
const points=z.array(z.array(z.tuple([z.number().min(0).max(1),z.number().min(0).max(1)])).min(2).max(500)).min(1).max(16);
const confirmSchema=z.object({days:z.array(daySchema).length(7),signature:points,requestId:z.string().uuid(),revision:z.number().int().nonnegative(),note:z.string().trim().max(1000).optional()}).strict();
const crewSchema=z.object({members:z.array(z.object({id:idSchema,days:z.array(z.object({date:z.string(),workUnits:z.number().int().min(0).max(2)}).strict()).min(1).max(7)}).strict()).min(1).max(40)}).strict();
const active=(e:Worker,d:string)=>e.hired_on<=d&&(!e.inactive_on||e.inactive_on>d);
const dates=(w:string)=>Array.from({length:7},(_,i)=>shift(w,i));
const localDate=()=>localStamp(new Date()).slice(0,10);
function weekFrom(req:FastifyRequest):string{
 const value=z.object({week:z.string()}).parse(req.params).week;
 try{if(monday(value)!==value||value>completedWeek(new Date()))throw new Error('Invalid week')}catch{throw new HttpError(400,'Select a completed Monday–Sunday week')}
 return value;
}
async function worker(c:Pool|PoolClient,id:string):Promise<Worker>{
 const r=await c.query('SELECT id,display_name,role,department,language,hired_on,inactive_on FROM employees WHERE id=$1',[id]);
 if(!r.rows[0])throw new HttpError(404,'Employee not found');return r.rows[0] as Worker;
}
async function ensureWeek(c:PoolClient,week:string){
 await c.query("INSERT INTO payroll_weeks(week_start,due_at,final_at) SELECT $1,($1::date+8+due_tuesday) AT TIME ZONE timezone,($1::date+9+final_wednesday) AT TIME ZONE timezone FROM company_settings ON CONFLICT DO NOTHING",[week]);
 const r=await c.query('SELECT * FROM payroll_weeks WHERE week_start=$1 FOR UPDATE',[week]);
 if(r.rows[0].status==='Locked')throw new HttpError(409,'This payroll week is locked');
 return r.rows[0];
}
async function ensureSheet(c:PoolClient,id:string,w:string){
 await c.query('INSERT INTO timesheets(employee_id,week_start) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,w]);
 return (await c.query('SELECT * FROM timesheets WHERE employee_id=$1 AND week_start=$2 FOR UPDATE',[id,w])).rows[0];
}
async function audit(c:PoolClient,a:Actor,id:string,sheet:number,action:string,before:unknown,after:unknown,reason:string|null=null){
 await c.query('INSERT INTO audit_events(actor_id,subject_id,sheet_id,action,before_data,after_data,reason) VALUES($1,$2,$3,$4,$5,$6,$7)',[a.id,id,sheet,action,JSON.stringify(before),JSON.stringify(after),reason]);
}
async function transition(c:PoolClient,a:Actor,s:{id:number;employee_id:string;state:State},to:State,reason:string|null=null){
 assertTransition(s.state,to,a.role);
 await c.query('UPDATE timesheets SET state=$2 WHERE id=$1',[s.id,to]);
 await audit(c,a,s.employee_id,s.id,'transition',{state:s.state},{state:to},reason);s.state=to;
}
async function readDays(c:Pool|PoolClient,id:number):Promise<Day[]>{
 const r=await c.query("SELECT d.work_date AS date,d.work_units AS \"workUnits\",d.minutes,coalesce(p.units,0)::int AS \"ptoUnits\" FROM timesheet_days d LEFT JOIN pto_requests p ON p.sheet_id=d.sheet_id AND p.work_date=d.work_date AND p.state IN ('Pending','Approved') WHERE d.sheet_id=$1 ORDER BY d.work_date",[id]);
 return r.rows as Day[];
}
async function readOwn(pool:Pool,id:string,w:string){
 const e=await worker(pool,id);
 if(!dates(w).some(d=>active(e,d)))throw new HttpError(404,'No employment record in this week');
 const s=(await pool.query('SELECT id,state,revision,submitted_at,dispute_note FROM timesheets WHERE employee_id=$1 AND week_start=$2',[id,w])).rows[0];
 const existing=s?await readDays(pool,s.id):[];
 const days=dates(w).map((date,i)=>existing.find(d=>d.date===date)??{date,workUnits:active(e,date)&&i<5?2:0,ptoUnits:0,minutes:null});
 const account=(await pool.query("SELECT p.balance_units,coalesce((SELECT sum(r.units) FROM pto_requests r WHERE r.employee_id=p.employee_id AND r.state='Pending' AND r.sheet_id IS DISTINCT FROM $2),0)::int AS reserved FROM pto_accounts p WHERE p.employee_id=$1",[id,s?.id??null])).rows[0];
 const settings=(await pool.query('SELECT track_hours,due_tuesday::text AS due_tuesday,final_wednesday::text AS final_wednesday FROM company_settings')).rows[0];
 const period=(await pool.query('SELECT status FROM payroll_weeks WHERE week_start=$1',[w])).rows[0];
 return {week:w,days,eligible:dates(w).map(d=>active(e,d)),state:s?.state??'Draft',revision:s?.revision??0,submittedAt:s?.submitted_at??null,disputeNote:s?.dispute_note??null,availablePto:Math.max(0,(account?.balance_units??0)-(account?.reserved??0)),settings,locked:period?.status==='Locked',totals:sumUnits(days)};
}
async function permittedDates(c:Pool|PoolClient,a:Actor,e:Worker,w:string):Promise<string[]>{
 const eligible=dates(w).filter(d=>active(e,d));
 if(a.role==='Office'||a.role==='Owner')return eligible;
 const {rows}=await c.query("SELECT ca.starts_on,ca.ends_before FROM crew_assignments ca JOIN crews cr ON cr.id=ca.crew_id WHERE ca.employee_id=$1 AND cr.lead_id=$2 AND ca.starts_on<=$3::date+6 AND (ca.ends_before IS NULL OR ca.ends_before>$3::date)",[e.id,a.id,w]);
 return eligible.filter(d=>rows.some(r=>r.starts_on<=d&&(!r.ends_before||r.ends_before>d)));
}
async function crewRows(pool:Pool,a:Actor,w:string){
 requireCrewAccess(a);
 const {rows}=await pool.query("SELECT id,display_name,role,department,language,hired_on,inactive_on FROM employees WHERE hired_on<=$1::date+6 AND (inactive_on IS NULL OR inactive_on>$1::date) ORDER BY id",[w]);
 const members=[];
 for(const e of rows as Worker[]){
  const allowed=await permittedDates(pool,a,e,w);if(!allowed.length)continue;
  const s=(await pool.query('SELECT id,state,revision FROM timesheets WHERE employee_id=$1 AND week_start=$2',[e.id,w])).rows[0];
  const existing=s?await readDays(pool,s.id):[];
  members.push({id:e.id,name:e.display_name,state:s?.state??'Draft',allowed,days:dates(w).map(date=>({date,workUnits:existing.find(d=>d.date===date)?.workUnits??null}))});
 }
 return {week:w,members};
}
function validateSignature(signature:number[][][]):Buffer{
 const encoded=Buffer.from(JSON.stringify(signature));
 if(encoded.length>262144)throw new HttpError(400,'Signature is too large');
 if(!signature.some(s=>s.some(p=>p[0]!==s[0][0]||p[1]!==s[0][1])))throw new HttpError(400,'Draw your signature before confirming');
 return encoded;
}
export async function buildApp(pool:Pool,cfg:Config,provider:MessageProvider){
 const app=Fastify({logger:false,bodyLimit:400000,disableRequestLogging:true});
 await app.register(cookie);
 await app.register(helmet,{contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'"],imgSrc:["'self'","data:"],connectSrc:["'self'"],objectSrc:["'none'"],baseUri:["'none'"],frameAncestors:["'none'"],formAction:["'self'"],upgradeInsecureRequests:cfg.secure?[]:null}},referrerPolicy:{policy:'no-referrer'},strictTransportSecurity:cfg.secure?{maxAge:31536000}:false});
 await app.register(rateLimit,{global:false});
 app.addHook('onRequest',async(req,reply)=>{
  reply.header('Cache-Control','no-store').header('X-Robots-Tag','noindex, nofollow');
  if(req.url.startsWith('/api/')&&!['GET','HEAD','OPTIONS'].includes(req.method)){
   if(req.headers.origin!==cfg.origin||req.headers['x-millers-csrf']!=='1')throw new HttpError(403,'Request origin rejected');
  }
 });
 app.setErrorHandler((err,req,reply)=>{
  if(err instanceof ZodError)return reply.code(400).send({error:'Check the submitted values'});
  if(err instanceof HttpError)return reply.code(err.statusCode).send({error:err.message});
  if((err as {statusCode?:number}).statusCode===429)return reply.code(429).send({error:'Too many attempts. Try again later.'});
  // Never return database details, credentials, tokens or request contents.
  console.error(JSON.stringify({event:'request_failed',route:req.routeOptions.url,code:(err as {code?:string}).code??'unexpected'}));
  return reply.code(500).send({error:'Could not save your request. Please retry.'});
 });
 app.get('/health',async()=>{await pool.query('SELECT 1');return {status:'ok',mode:'staging'}});
 async function authenticate(id:string,reply:FastifyReply,check:(c:PoolClient,stored:string)=>Promise<boolean>){
  const result=await tx(pool,async c=>{
   const r=await c.query("SELECT ac.pin_hash,ac.failed_attempts,ac.blocked_until FROM auth_credentials ac JOIN employees e ON e.id=ac.employee_id WHERE ac.employee_id=$1 AND e.hired_on<=$2 AND (e.inactive_on IS NULL OR e.inactive_on>$2) FOR UPDATE OF ac",[id,localDate()]);
   const row=r.rows[0];if(!row||row.blocked_until&&new Date(row.blocked_until)>new Date())return null;
   if(!await check(c,row.pin_hash)){
    await c.query("UPDATE auth_credentials SET failed_attempts=failed_attempts+1,blocked_until=CASE WHEN failed_attempts+1>=5 THEN now()+interval '15 minutes' ELSE NULL END WHERE employee_id=$1",[id]);return null;
   }
   await c.query('UPDATE auth_credentials SET failed_attempts=0,blocked_until=NULL WHERE employee_id=$1',[id]);
   return newSession(c,id);
  });
  if(!result)throw new HttpError(401,'Invalid or temporarily locked sign-in');
  setSession(reply,result,cfg.secure,false);return {ok:true};
 }
 app.post('/api/auth/pin',{config:{rateLimit:{max:15,timeWindow:'15 minutes'}}},async(req,reply)=>{
  const b=z.object({id:idSchema,pin:z.string().regex(/^[0-9]{4}$/)}).strict().parse(req.body);
  return authenticate(b.id,reply,async(_c,stored)=>validPin(b.pin,stored,cfg.secret));
 });
 app.post('/api/auth/code/request',{config:{rateLimit:{max:5,timeWindow:'15 minutes'}}},async(req)=>{
  const b=z.object({id:idSchema,channel:z.enum(['sms','email'])}).strict().parse(req.body);
  const result=await tx(pool,async c=>{
   const r=await c.query("SELECT id FROM employees WHERE id=$1 AND hired_on<=$2 AND (inactive_on IS NULL OR inactive_on>$2) FOR UPDATE",[b.id,localDate()]);
   if(!r.rowCount)return null;
   return issueCode(c,b.id,cfg.secret);
  });
  if(result)await provider.send({employeeId:b.id,channel:b.channel,text:'Staging sign-in code: '+result});
  return {ok:true,mode:'staging'};
 });
 app.post('/api/auth/code/verify',{config:{rateLimit:{max:15,timeWindow:'15 minutes'}}},async(req,reply)=>{
  const b=z.object({id:idSchema,code:z.string().regex(/^[0-9]{6}$/)}).strict().parse(req.body);
  return authenticate(b.id,reply,async c=>{
   const q=await c.query("UPDATE login_tokens SET consumed_at=now() WHERE token_hash=$1 AND employee_id=$2 AND purpose='login' AND expires_at>now() AND consumed_at IS NULL RETURNING employee_id",[codeHash(b.id,b.code,cfg.secret),b.id]);return q.rowCount===1;
  });
 });
 app.post('/api/auth/magic',{config:{rateLimit:{max:20,timeWindow:'15 minutes'}}},async(req,reply)=>{
  const {token}=z.object({token:z.string().max(150)}).strict().parse(req.body);
  if(!verifyMagic(token,cfg.secret))throw new HttpError(401,'Invalid or expired confirmation link');
  const result=await tx(pool,async c=>{
   const r=await c.query("UPDATE login_tokens t SET consumed_at=now() FROM employees e WHERE t.employee_id=e.id AND t.token_hash=$1 AND t.purpose='weekly-confirm' AND t.expires_at>now() AND t.consumed_at IS NULL AND (e.inactive_on IS NULL OR e.inactive_on>$2) RETURNING t.employee_id,t.week_start",[digest(token),localDate()]);
   if(!r.rows[0])return null;const row=r.rows[0];return {raw:await newSession(c,row.employee_id,row.week_start),week:row.week_start};
  });
  if(!result)throw new HttpError(401,'Invalid or used confirmation link');
  setSession(reply,result.raw,cfg.secure,true);return {ok:true,week:result.week};
 });
 app.get('/api/session',async req=>{
  const a=await sessionActor(pool,req);return {id:a.id,name:a.display_name,role:a.role,department:a.department,language:a.language,restrictedWeek:a.restricted_week,week:a.restricted_week??completedWeek(new Date())};
 });
 app.post('/api/auth/logout',async(req,reply)=>{
  const a=await sessionActor(pool,req);await pool.query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1',[a.tokenHash]);reply.clearCookie('ms_session',{path:'/',httpOnly:true,secure:cfg.secure,sameSite:'strict'});return {ok:true};
 });
 app.post('/api/auth/revoke/:id',async req=>{
  const a=await sessionActor(pool,req);if(a.role!=='Owner'||a.restricted_week)throw new HttpError(403,'Owner permission required');
  const {id}=z.object({id:idSchema}).parse(req.params);
  const result=await pool.query('UPDATE sessions SET revoked_at=now() WHERE employee_id=$1 AND revoked_at IS NULL',[id]);return {revoked:result.rowCount};
 });
 app.get('/api/week/:week',async req=>{const a=await sessionActor(pool,req),w=weekFrom(req);requireWeekAccess(a,w);return readOwn(pool,a.id,w)});
 app.post('/api/week/:week/confirm',async req=>{
  const a=await sessionActor(pool,req),w=weekFrom(req);requireWeekAccess(a,w);const b=confirmSchema.parse(req.body);const signature=validateSignature(b.signature);
  await tx(pool,async c=>{
   const period=await ensureWeek(c,w);const e=await worker(c,a.id);
   if(!dates(w).some(d=>active(e,d)))throw new HttpError(403,'No employment record for this week');
   const prior=(await c.query('SELECT c.sheet_id,t.week_start FROM confirmations c JOIN timesheets t ON t.id=c.sheet_id WHERE c.employee_id=$1 AND c.client_request_id=$2',[a.id,b.requestId])).rows[0];
   if(prior){if(prior.week_start!==w)throw new HttpError(409,'Confirmation belongs to another week');return;}
   const settings=(await c.query('SELECT track_hours,due_tuesday::text AS due FROM company_settings')).rows[0];
   try{validateDays(w,b.days,settings.track_hours)}catch{throw new HttpError(400,'Invalid workday, hours or PTO')}
   if(b.days.some(d=>!active(e,d.date)&&(d.workUnits||d.ptoUnits||d.minutes)))throw new HttpError(400,'Work and PTO must fall within employment dates');
   const existing=(await c.query('SELECT * FROM timesheets WHERE employee_id=$1 AND week_start=$2',[a.id,w])).rows[0];
   if((existing?.revision??0)!==b.revision)throw new HttpError(409,'Week changed. Refresh and review again.');
   const s=await ensureSheet(c,a.id,w);if(!['Draft','Submitted'].includes(s.state))throw new HttpError(409,'This week is already submitted or under review');
   const old=await readDays(c,s.id);
   const corrected=s.state==='Submitted'&&old.some(d=>b.days.find(x=>x.date===d.date)?.workUnits!==d.workUnits);
   if(corrected&&!b.note)throw new HttpError(400,'Tell management why the crew sheet needs a correction');
   const account=(await c.query('SELECT balance_units FROM pto_accounts WHERE employee_id=$1 FOR UPDATE',[a.id])).rows[0];
   const reserved=(await c.query("SELECT coalesce(sum(units),0)::int AS units FROM pto_requests WHERE employee_id=$1 AND state='Pending'",[a.id])).rows[0].units;
   const units=sumUnits(b.days).requestedPto;
   if(units&&!availablePto(account?.balance_units??0,reserved,units))throw new HttpError(409,'Not enough available PTO');
   for(const d of b.days){
    await c.query("INSERT INTO timesheet_days(sheet_id,week_start,work_date,work_units,minutes) VALUES($1,$2,$3,$4,$5) ON CONFLICT(sheet_id,work_date) DO UPDATE SET work_units=excluded.work_units,minutes=excluded.minutes",[s.id,w,d.date,d.workUnits,d.minutes??null]);
    if(d.ptoUnits)await c.query('INSERT INTO pto_requests(sheet_id,employee_id,work_date,units) VALUES($1,$2,$3,$4)',[s.id,a.id,d.date,d.ptoUnits]);
   }
   const revision=Number(s.revision)+1;
   await c.query('UPDATE timesheets SET revision=$2,submitted_by=coalesce(submitted_by,$3),submitted_at=coalesce(submitted_at,now()),dispute_note=$4 WHERE id=$1',[s.id,revision,a.id,b.note??null]);
   await audit(c,a,a.id,s.id,'confirm_entries',old,b.days,b.note??null);
   if(s.state==='Draft')await transition(c,a,s,'Submitted');
   await c.query('INSERT INTO confirmations(sheet_id,employee_id,sheet_revision,signature_data,attestation,client_request_id) VALUES($1,$2,$3,$4,$5,$6)',[s.id,a.id,revision,signature,'I confirm the listed workdays and PTO requests are accurate.',b.requestId]);
   await transition(c,a,s,'Confirmed');
   await transition(c,a,s,classify(b.days,new Date()>new Date(period.due_at),corrected,false),b.note??null);
  });
  return readOwn(pool,a.id,w);
 });
 app.post('/api/week/:week/dispute',async req=>{
  const a=await sessionActor(pool,req),w=weekFrom(req);requireWeekAccess(a,w);
  const b=z.object({note:z.string().trim().min(3).max(1000),revision:z.number().int().positive()}).strict().parse(req.body);
  await tx(pool,async c=>{
   await ensureWeek(c,w);
   const s=(await c.query('SELECT * FROM timesheets WHERE employee_id=$1 AND week_start=$2 FOR UPDATE',[a.id,w])).rows[0];
   if(!s||s.state!=='Submitted'||s.revision!==b.revision)throw new HttpError(409,'No current crew submission to dispute');
   await c.query('UPDATE timesheets SET dispute_note=$2,revision=revision+1 WHERE id=$1',[s.id,b.note]);
   await transition(c,a,s,'Disputed',b.note);await transition(c,a,s,'Needs Review',b.note);
  });return readOwn(pool,a.id,w);
 });
 app.get('/api/crew/:week',async req=>{const a=await sessionActor(pool,req);return crewRows(pool,a,weekFrom(req))});
 app.post('/api/crew/:week',async req=>{
  const a=await sessionActor(pool,req);requireCrewAccess(a);const w=weekFrom(req),b=crewSchema.parse(req.body);
  if(new Set(b.members.map(x=>x.id)).size!==b.members.length)throw new HttpError(400,'Duplicate crew member');
  const results=await tx(pool,async c=>{
   await ensureWeek(c,w);const out:{id:string;state:string;link?:string}[]=[];
   for(const member of [...b.members].sort((x,y)=>x.id.localeCompare(y.id))){
    const e=await worker(c,member.id),allowed=await permittedDates(c,a,e,w);
    if(!allowed.length||new Set(member.days.map(d=>d.date)).size!==member.days.length||member.days.some(d=>!allowed.includes(d.date)))throw new HttpError(403,'Crew assignment does not permit these workdays');
    const s=await ensureSheet(c,e.id,w);if(s.state!=='Draft')throw new HttpError(409,'A crew member has already submitted. Refresh the sheet.');
    const old=await readDays(c,s.id);
    for(const d of member.days){
     const existing=old.find(x=>x.date===d.date);
     if(existing&&existing.workUnits!==d.workUnits)throw new HttpError(409,'A previously recorded day needs a documented correction');
     await c.query('INSERT INTO timesheet_days(sheet_id,week_start,work_date,work_units) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[s.id,w,d.date,d.workUnits]);
    }
    for(const date of dates(w).filter(d=>!active(e,d)))await c.query('INSERT INTO timesheet_days(sheet_id,week_start,work_date,work_units) VALUES($1,$2,$3,0) ON CONFLICT DO NOTHING',[s.id,w,date]);
    const after=await readDays(c,s.id);
    await c.query('UPDATE timesheets SET revision=revision+1 WHERE id=$1',[s.id]);
    await audit(c,a,e.id,s.id,'crew_entries',old,after);
    if(after.length===7){
     await c.query('UPDATE timesheets SET submitted_by=$2,submitted_at=now() WHERE id=$1',[s.id,a.id]);await transition(c,a,s,'Submitted');
     const link=await issueMagic(c,e.id,w,cfg.secret,cfg.origin);
     const k='crew:'+w+':'+e.id+':'+(Number(s.revision)+1);
     await c.query("INSERT INTO notifications(employee_id,week_start,kind,scheduled_at,dedupe_key,status) VALUES($1,$2,'crew-confirm',now(),$3,'Pending')",[e.id,w,k]);
     out.push({id:e.id,state:'Submitted',link});
    }else out.push({id:e.id,state:'Draft'});
   }return out;
  });
  for(const r of results)if(r.link){
   await provider.send({employeeId:r.id,channel:'sms',text:'Review your crew timesheet: '+r.link});
   await pool.query("UPDATE notifications SET status='Stubbed' WHERE employee_id=$1 AND week_start=$2 AND kind='crew-confirm' AND status='Pending'",[r.id,w]);
  }
  return {members:results.map(({id,state})=>({id,state}))};
 });
 // Staging-only review harness. The server refuses to start outside staging.
 app.post('/api/staging/link',async req=>{
  const a=await sessionActor(pool,req);if(a.role!=='Owner'||a.restricted_week)throw new HttpError(403,'Owner permission required');
  const b=z.object({id:idSchema,week:z.string()}).strict().parse(req.body);
  if(monday(b.week)!==b.week||b.week>completedWeek(new Date()))throw new HttpError(400,'Select a completed week');
  const e=await worker(pool,b.id);if(!dates(b.week).some(d=>active(e,d)))throw new HttpError(400,'Employee not active this week');
  const link=await tx(pool,c=>issueMagic(c,b.id,b.week,cfg.secret,cfg.origin));
  return {link,mode:'staging'};
 });
 if(cfg.serveUi){
  // Serve only fixed shell files and files enumerated from the build directory.
  const assets=new Set(await readdir(resolve('dist','assets')));
  const contentType=(name:string)=>name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':name.endsWith('.svg')?'image/svg+xml':name.endsWith('.png')?'image/png':name.endsWith('.woff2')?'font/woff2':'application/octet-stream';
  for(const [route,file,type] of [['/','index.html','text/html; charset=utf-8'],['/manifest.webmanifest','manifest.webmanifest','application/manifest+json'],['/sw.js','sw.js','text/javascript; charset=utf-8'],['/icon.svg','icon.svg','image/svg+xml']]){
   app.get(route,async(_req,reply)=>reply.type(type).send(await readFile(resolve('dist',file))));
  }
  app.get('/assets/:file',async(req,reply)=>{
   const {file}=z.object({file:z.string()}).parse(req.params);
   if(!assets.has(file)||file.includes('/')||file.includes('\\'))throw new HttpError(404,'Not found');
   return reply.type(contentType(file)).send(await readFile(resolve('dist','assets',file)));
  });
 }
 return app;
}
