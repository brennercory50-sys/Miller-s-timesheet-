const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {randomBytes,randomUUID}=require('node:crypto');
const {migrate,seedStaging}=require('../build/db.js');
const {hashPin}=require('../build/auth.js');
const {buildApp}=require('../build/api.js');
const {completedWeek,shift}=require('../build/domain.js');
const {weeklyReminder}=require('../build/messages.js');
const secret=randomBytes(32).toString('hex'),origin='http://localhost:3000';
const db=process.env.TEST_DATABASE_URL||process.env.DATABASE_URL;
if(!db||process.env.ALLOW_STAGING_TESTS!=='1')throw new Error('Dedicated staging/test database and ALLOW_STAGING_TESTS=1 required');
const schema='test_'+randomBytes(10).toString('hex');
let admin,pool,app;
const messages=[];
const provider={send:async m=>{messages.push(m)}};
const week=completedWeek(new Date());
const days=()=>Array.from({length:7},(_,i)=>({date:shift(week,i),workUnits:i<5?2:0,ptoUnits:0}));
const signature=[[[.1,.1],[.2,.3],[.4,.2]]];
const headers={origin,'x-millers-csrf':'1'};
before(async()=>{
 admin=new Pool({connectionString:db,max:2});
 await admin.query('CREATE SCHEMA '+schema);
 pool=new Pool({connectionString:db,options:'-c search_path='+schema,max:8});
 await migrate(pool);await seedStaging(pool,()=>hashPin('2468',secret));
 app=await buildApp(pool,{secret,origin,secure:false,serveUi:false},provider);await app.ready();
});
after(async()=>{if(app)await app.close();if(pool)await pool.end();if(admin){await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end()}});
async function req(method,url,cookie,payload){
 return app.inject({method,url,headers:{...headers,...(cookie?{cookie}:{}),...(payload?{'content-type':'application/json'}:{})},payload});
}
async function login(id){
 const r=await req('POST','/api/auth/pin',null,{id,pin:'2468'});assert.equal(r.statusCode,200,r.body);
 return String(r.headers['set-cookie']).split(';')[0];
}
async function own(cookie){const r=await req('GET','/api/week/'+week,cookie);assert.equal(r.statusCode,200,r.body);return r.json()}
async function confirm(cookie,data,revision,requestId=randomUUID(),note){
 return req('POST','/api/week/'+week+'/confirm',cookie,{days:data,revision,signature,requestId,...(note?{note}:{})});
}
test('seed contains 31 fictitious employees and four roles',async()=>{
 const a=await pool.query('SELECT count(*)::int AS n,count(DISTINCT role)::int AS roles FROM employees');assert.deepEqual(a.rows[0],{n:31,roles:4});
 const p=await pool.query('SELECT count(*)::int AS n,sum(balance_units)::int AS units FROM pto_accounts');assert.deepEqual(p.rows[0],{n:31,units:310});
});
test('unauthenticated and cross-origin requests are blocked',async()=>{
 assert.equal((await req('GET','/api/week/'+week)).statusCode,401);
 const r=await app.inject({method:'POST',url:'/api/auth/pin',headers:{origin:'https://unrelated.invalid','x-millers-csrf':'1'},payload:{id:'MS-009',pin:'2468'}});assert.equal(r.statusCode,403);
});
test('PIN sign in, self-confirmation, replay protection and IDOR',async()=>{
 const a=await login('MS-009'),b=await login('MS-010');
 assert.equal((await req('GET','/api/crew/'+week,a)).statusCode,403);
 assert.equal((await req('POST','/api/crew/'+week,a,{members:[{id:'MS-010',days:[{date:week,workUnits:2}]}]})).statusCode,403);
 const r=await req('POST','/api/week/'+week+'/confirm',a,{days:days(),signature,requestId:randomUUID(),revision:0,employeeId:'MS-010'});assert.equal(r.statusCode,400);
 const current=await own(a),id=randomUUID();assert.equal(current.state,'Draft');
 const first=await confirm(a,days(),current.revision,id);assert.equal(first.statusCode,200,first.body);
 const repeat=await confirm(a,days(),current.revision,id);assert.equal(repeat.statusCode,200,repeat.body);
 assert.equal((await own(b)).state,'Draft');
 assert.equal((await req('GET','/api/week/'+week+'?employeeId=MS-010',a)).json().state,first.json().state);
 const q=await pool.query('SELECT count(*)::int AS n FROM confirmations WHERE employee_id=$1',['MS-009']);assert.equal(q.rows[0].n,1);
 const logs=await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE subject_id='MS-009' AND action='transition'");assert.equal(logs.rows[0].n,3);
});
test('employee requests PTO without deducting balance',async()=>{
 const a=await login('MS-018'),w=await own(a),data=days();data[1].workUnits=0;data[1].ptoUnits=2;
 const r=await confirm(a,data,w.revision);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().state,'Needs Review');
 const p=await pool.query("SELECT balance_units FROM pto_accounts WHERE employee_id='MS-018'");assert.equal(p.rows[0].balance_units,10);
 const pending=await pool.query("SELECT units,state FROM pto_requests WHERE employee_id='MS-018'");assert.deepEqual(pending.rows,[{units:2,state:'Pending'}]);
});
test('lead cannot edit another crew and submits six members',async()=>{
 const lead=await login('MS-007');const r=await req('GET','/api/crew/'+week,lead);assert.equal(r.statusCode,200,r.body);
 assert.ok(r.json().members.every(m=>!['MS-014','MS-015','MS-016','MS-017','MS-018'].includes(m.id)));
 const bad=await req('POST','/api/crew/'+week,lead,{members:[{id:'MS-014',days:[{date:week,workUnits:2}]}]});assert.equal(bad.statusCode,403);
 const six=r.json().members.filter(m=>m.state==='Draft').slice(0,6);assert.equal(six.length,6);
 const good=await req('POST','/api/crew/'+week,lead,{members:six.map(m=>({id:m.id,days:m.allowed.map(date=>({date,workUnits:days().find(d=>d.date===date).workUnits}))}))});
 assert.equal(good.statusCode,200,good.body);assert.ok(good.json().members.every(m=>m.state==='Submitted'));assert.ok(messages.some(m=>m.employeeId===six[0].id&&m.text.includes('#confirm=')));
});
test('signed single-use link cannot be replayed or access crew data',async()=>{
 const owner=await login('MS-001'),l=await req('POST','/api/staging/link',owner,{id:'MS-010',week});assert.equal(l.statusCode,200,l.body);
 const token=new URLSearchParams(new URL(l.json().link).hash.slice(1)).get('confirm');
 assert.equal((await req('POST','/api/auth/magic',null,{token:token+'x'})).statusCode,401);
 const r=await req('POST','/api/auth/magic',null,{token});assert.equal(r.statusCode,200,r.body);
 const c=String(r.headers['set-cookie']).split(';')[0];
 assert.equal((await req('GET','/api/session',c)).json().id,'MS-010');assert.equal((await req('GET','/api/week/'+shift(week,-7),c)).statusCode,403);
 assert.equal((await req('GET','/api/crew/'+week,c)).statusCode,403);
 assert.equal((await req('POST','/api/auth/magic',null,{token})).statusCode,401);
 const w=await own(c),data=w.days;assert.equal(w.state,'Submitted');
 data[2]={...data[2],workUnits:1,ptoUnits:1};
 assert.equal((await confirm(c,data,w.revision)).statusCode,400);
 const changed=await confirm(c,data,w.revision,randomUUID(),'Worked a half day');assert.equal(changed.statusCode,200,changed.body);assert.equal(changed.json().state,'Needs Review');
});
test('split crew, midweek hire and deactivation respect date boundaries',async()=>{
 const id='MS-030';
 await pool.query('UPDATE employees SET hired_on=$2,inactive_on=$3 WHERE id=$1',[id,shift(week,2),shift(week,6)]);
 await pool.query("INSERT INTO crew_assignments(employee_id,crew_id,starts_on,ends_before) SELECT $1,id,$2,$3 FROM crews WHERE label='Demo Crew A'",[id,shift(week,2),shift(week,4)]);
 await pool.query("INSERT INTO crew_assignments(employee_id,crew_id,starts_on,ends_before) SELECT $1,id,$2,$3 FROM crews WHERE label='Demo Crew B'",[id,shift(week,4),shift(week,6)]);
 const a=await login('MS-007'),b=await login('MS-008');
 const wrong=await req('POST','/api/crew/'+week,a,{members:[{id,days:[{date:shift(week,4),workUnits:2}]}]});assert.equal(wrong.statusCode,403);
 const one=await req('POST','/api/crew/'+week,a,{members:[{id,days:[{date:shift(week,2),workUnits:2},{date:shift(week,3),workUnits:2}]}]});assert.equal(one.statusCode,200,one.body);assert.equal(one.json().members[0].state,'Draft');
 const two=await req('POST','/api/crew/'+week,b,{members:[{id,days:[{date:shift(week,4),workUnits:2},{date:shift(week,5),workUnits:0}]}]});assert.equal(two.statusCode,200,two.body);assert.equal(two.json().members[0].state,'Submitted');
});
test('office can submit when lead is absent; owner can revoke session',async()=>{
 const office=await login('MS-003'),owner=await login('MS-001'),emp=await login('MS-027');
 const r=await req('POST','/api/crew/'+week,office,{members:[{id:'MS-027',days:days().map(({date,workUnits})=>({date,workUnits}))}]});assert.equal(r.statusCode,200,r.body);assert.equal((await own(emp)).state,'Submitted');
 assert.equal((await req('POST','/api/auth/revoke/MS-027',office,{})).statusCode,403);
 assert.equal((await req('POST','/api/auth/revoke/MS-027',owner,{})).statusCode,200);
 assert.equal((await req('GET','/api/session',emp)).statusCode,401);
});
test('PTO reservation concurrency and immutable audit records',async()=>{
 const id='MS-031';await pool.query('UPDATE pto_accounts SET balance_units=2 WHERE employee_id=$1',[id]);
 async function draft(w){
  await pool.query("INSERT INTO payroll_weeks(week_start,due_at,final_at) VALUES($1,now(),now()+interval '1 day') ON CONFLICT DO NOTHING",[w]);
  const s=await pool.query('INSERT INTO timesheets(employee_id,week_start) VALUES($1,$2) RETURNING id',[id,w]);
  await pool.query('INSERT INTO timesheet_days(sheet_id,week_start,work_date,work_units) VALUES($1,$2,$2,0)',[s.rows[0].id,w]);return s.rows[0].id;
 }
 const w1=shift(week,-7),w2=shift(week,-14),s1=await draft(w1),s2=await draft(w2);
 const out=await Promise.allSettled([[s1,w1],[s2,w2]].map(([s,w])=>pool.query('INSERT INTO pto_requests(sheet_id,employee_id,work_date,units) VALUES($1,$2,$3,2)',[s,id,w])));
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
 await assert.rejects(pool.query("UPDATE audit_events SET action='tampered'"));
 await assert.rejects(pool.query('DELETE FROM pto_ledger'));
});
test('Tuesday reminder is Eastern, deduplicated, and stub-only',async()=>{
 const t=new Date('2026-12-08T20:00:00Z');
 const n=await weeklyReminder(pool,t,provider,secret,origin);assert.ok(n>0);
 assert.equal(await weeklyReminder(pool,t,provider,secret,origin),0);
 assert.ok(messages.every(m=>/^MS-\d+$/.test(m.employeeId)&&['sms','email'].includes(m.channel)));
});
