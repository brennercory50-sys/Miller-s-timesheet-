import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {words,Lang,W} from './strings';
import {queued,storeQueue,Queued} from './offline';
import './styles.css';
import {millerLogo} from './logo';
type Session={id:string;name:string;role:string;department:string;language:Lang;restrictedWeek:string|null;week:string};
type Day={date:string;workUnits:number;ptoUnits:number;minutes?:number|null};
type Week={week:string;days:Day[];eligible:boolean[];state:string;revision:number;availablePto:number;locked:boolean;settings:{track_hours:boolean;due_tuesday:string;final_wednesday:string}};
type CrewMember={id:string;name:string;state:string;allowed:string[];days:{date:string;workUnits:number|null}[]};
type Crew={week:string;members:CrewMember[]};
type Point=[number,number];type Strokes=Point[][];
class ApiError extends Error{constructor(public status:number,message:string){super(message)}}
async function api<T>(path:string,body?:unknown):Promise<T>{
 const r=await fetch('/api/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json','X-Millers-CSRF':'1'},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await r.json();if(!r.ok)throw new ApiError(r.status,data.error??'Request failed');return data as T;
}
function errText(error:unknown,t:W,lang:Lang):string{
 if(error instanceof ApiError){if(error.status===401)return t.expired;if(lang==='en')return error.message;return t.error}
 return t.error;
}
function dateText(s:string,lang:Lang){return new Intl.DateTimeFormat(lang,{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(s+'T00:00:00Z'))}
function stateText(s:string,t:W){return ({'Draft':t.draft,'Submitted':t.submitted,'Ready':t.ready,'Needs Review':t.needsReview,'Locked':t.locked,'Disputed':t.disputed,'Confirmed':t.confirmed,'Approved':t.approved,'Reopened':t.reopened} as Record<string,string>)[s]??s}
function themeSaved(){try{return localStorage.getItem('ms-theme')??'light'}catch{return 'light'}}
function langSaved():Lang{try{return localStorage.getItem('ms-lang')==='es'?'es':'en'}catch{return 'en'}}
function App(){
 const [lang,setLang]=useState<Lang>(langSaved),[theme,setTheme]=useState(themeSaved),[session,setSession]=useState<Session|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState(''),[screen,setScreen]=useState<'week'|'crew'>('week'),[online,setOnline]=useState(navigator.onLine);
 const [q,setQ]=useState<Queued|null>(null),[queueError,setQueueError]=useState(false);
 const t=words[lang];
 useEffect(()=>{document.documentElement.dataset.theme=theme;document.documentElement.lang=lang;try{localStorage.setItem('ms-theme',theme);localStorage.setItem('ms-lang',lang)}catch{}},[theme,lang]);
 useEffect(()=>{const up=()=>setOnline(navigator.onLine);window.addEventListener('online',up);window.addEventListener('offline',up);return()=>{window.removeEventListener('online',up);window.removeEventListener('offline',up)}},[]);
 async function loadSession(){
  try{const s=await api<Session>('session');setSession(s);setError('');return s}
  catch(e){if(e instanceof ApiError&&e.status===401){setSession(null);return null}throw e}
 }
 useEffect(()=>{void(async()=>{
  try{
   const token=new URLSearchParams(location.hash.slice(1)).get('confirm');
   if(token){history.replaceState(null,'',location.pathname);try{await api('auth/magic',{token})}catch{setError(words[lang].usedLink);setSession(null);return}}
   await loadSession();
   try{setQ(await queued())}catch{}
  }catch(e){setError(errText(e,words[lang],lang))}finally{setBusy(false)}
 })()},[]);
 async function flush(q0:Queued,s:Session){
  if(q0.actor!==s.id)return;
  try{await api('week/'+q0.week+'/confirm',q0.payload);await storeQueue(null);setQ(null);setQueueError(false);setScreen('week');setError('')}
  catch{setQueueError(true)}
 }
 useEffect(()=>{if(online&&q&&session&&!queueError)void flush(q,session)},[online,q,session,queueError]);
 async function logout(){try{await api('auth/logout',{});await storeQueue(null).catch(()=>{});setQ(null);setSession(null);setError('')}catch(e){setError(errText(e,t,lang))}}
 const canCrew=!!session&&!session.restrictedWeek&&session.role!=='Employee';
 return <><header><div className="header-inner"><div className="brand"><img className="brand-logo" src={millerLogo} alt="Miller’s Screen"/><div><strong>{t.brand}</strong><small>WORKFORCE / PAYROLL</small></div></div><div className="header-controls"><label><span className="sr">{t.language}</span><select aria-label={t.language} value={lang} onChange={e=>setLang(e.target.value as Lang)}><option value="en">EN</option><option value="es">ES</option></select></label><label><span className="sr">{t.appearance}</span><select aria-label={t.appearance} value={theme} onChange={e=>setTheme(e.target.value)}><option value="light">{t.light}</option><option value="dark">{t.dark}</option><option value="sun">{t.sun}</option></select></label></div></div></header>
 <main><div className="stage">{t.staging}</div>{!online&&<div className="notice" role="status">{t.offline}</div>}{error&&<div className="error" role="alert">{error}</div>}
 {busy?<div className="card" role="status">{t.loading}</div>:!session?<Login t={t} lang={lang} onLogin={async()=>{await loadSession();setScreen('week')}}/>:<>
 <div className="identity"><div><b>{session.name}</b><small>{session.id} · {session.department}</small></div><button className="secondary compact" onClick={()=>void logout()} disabled={!!q&&q.actor===session.id}>{t.signOut}</button></div>
 {canCrew&&<nav aria-label={t.myWeek}><button className={screen==='week'?'selected':''} onClick={()=>setScreen('week')}>{t.myWeek}</button><button className={screen==='crew'?'selected':''} onClick={()=>setScreen('crew')}>{t.crew}</button></nav>}
 {q&&q.actor===session.id&&<div className="notice" role="status"><strong>{queueError?t.queueFailed:t.queued}</strong><div className="row"><button className="secondary" onClick={()=>void flush(q,session)} disabled={!online}>{t.retry}</button><button className="secondary" onClick={()=>void storeQueue(null).then(()=>{setQ(null);setQueueError(false)})}>{t.discard}</button></div></div>}
 {screen==='week'?<WeekView key={session.id+session.week+String(!!q)} session={session} t={t} lang={lang} online={online} disabled={!!q&&q.actor===session.id} onQueue={async payload=>{const item={actor:session.id,week:session.week,payload};await storeQueue(item);setQ(item);setQueueError(false)}}/>:canCrew?<CrewView session={session} t={t} lang={lang}/>:null}
 </>}
 <footer>{t.demoWarning}</footer></main></>
}
function Login({t,lang,onLogin}:{t:W;lang:Lang;onLogin:()=>Promise<void>}){
 const [id,setId]=useState('MS-009'),[pin,setPin]=useState(''),[code,setCode]=useState(''),[mode,setMode]=useState<'pin'|'code'>('pin'),[channel,setChannel]=useState<'sms'|'email'>('sms'),[sent,setSent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');try{await api(mode==='pin'?'auth/pin':'auth/code/verify',mode==='pin'?{id,pin}:{id,code});await onLogin()}catch(e){setError(e instanceof ApiError&&e.status===401?t.invalidCredentials:errText(e,t,lang))}finally{setBusy(false)}}
 async function send(){setBusy(true);setError('');try{await api('auth/code/request',{id,channel});setSent(true)}catch(e){setError(errText(e,t,lang))}finally{setBusy(false)}}
 return <section className="card login"><p className="eyebrow">{t.brand}</p><h1>{t.signIn}</h1><p className="muted">{t.samplePin}</p><div className="row"><button className={mode==='pin'?'selected':'secondary'} onClick={()=>setMode('pin')}>{t.pinMode}</button><button className={mode==='code'?'selected':'secondary'} onClick={()=>setMode('code')}>{t.codeMode}</button></div><form onSubmit={submit}><label>{t.id}<input required pattern="MS-[0-9]{3,}" value={id} onChange={e=>setId(e.target.value.toUpperCase())} autoComplete="username"/></label>{mode==='pin'?<label>{t.pin}<input type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required value={pin} onChange={e=>setPin(e.target.value)} autoComplete="current-password"/></label>:<><label>{t.sendCode}<select value={channel} onChange={e=>setChannel(e.target.value as 'sms'|'email')}><option value="sms">{t.sms}</option><option value="email">{t.email}</option></select></label><button type="button" className="secondary" disabled={busy||!/^MS-\d{3,}$/.test(id)} onClick={()=>void send()}>{t.sendCode}</button>{sent&&<p role="status">{t.codeSent}</p>}<label>{t.code}<input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={e=>setCode(e.target.value)} autoComplete="one-time-code"/></label></>}{error&&<div className="error" role="alert">{error}</div>}<button className="primary" disabled={busy} type="submit">{busy?t.sending:t.signIn}</button></form></section>
}
function WeekView({session,t,lang,online,disabled,onQueue}:{session:Session;t:W;lang:Lang;online:boolean;disabled:boolean;onQueue:(x:unknown)=>Promise<void>}){
 const [week,setWeek]=useState<Week|null>(null),[days,setDays]=useState<Day[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[note,setNote]=useState(''),[step,setStep]=useState<'days'|'sign'|'dispute'|'done'>('days'),[busy,setBusy]=useState(false);
 async function load(){setLoading(true);setError('');try{const w=await api<Week>('week/'+session.week);setWeek(w);setDays(w.days);setNote('')}catch(e){setError(errText(e,t,lang))}finally{setLoading(false)}}
 useEffect(()=>{void load()},[session.id,session.week]);
 if(loading)return <div className="card" role="status">{t.loading}</div>;
 if(!week)return <div className="card"><p role="alert">{error}</p><button className="secondary" onClick={()=>void load()}>{t.retry}</button></div>;
 const worked=days.reduce((s,d)=>s+d.workUnits,0),pto=days.reduce((s,d)=>s+d.ptoUnits,0);
 const editable=!disabled&&!week.locked&&['Draft','Submitted'].includes(week.state);
 const changed=week.state==='Submitted'&&days.some((d,i)=>d.workUnits!==week.days[i].workUnits);
 const tooMuch=pto>week.availablePto;
 const edit=(i:number,x:Partial<Day>)=>setDays(old=>old.map((d,j)=>i===j?{...d,...x}:d));
 async function sign(strokes:Strokes){
  if(!week)return;
  setBusy(true);setError('');
  const payload={days,signature:strokes,requestId:crypto.randomUUID(),revision:week.revision,note:note.trim()||undefined};
  try{
   if(!online){await onQueue(payload);return}
   const w=await api<Week>('week/'+session.week+'/confirm',payload);setWeek(w);setDays(w.days);setStep('done');
  }catch(e){if(e instanceof TypeError){try{await onQueue(payload)}catch{setError(t.error)}}else setError(errText(e,t,lang))}finally{setBusy(false)}
 }
 async function dispute(){if(!week)return;setBusy(true);setError('');try{const w=await api<Week>('week/'+session.week+'/dispute',{note:note.trim(),revision:week.revision});setWeek(w);setDays(w.days);setStep('done')}catch(e){setError(errText(e,t,lang))}finally{setBusy(false)}}
 if(step==='done')return <section className="success-screen" role="status"><div className="checkmark" aria-hidden="true">✓</div><h1>{t.done}</h1><p>{t.recorded}</p>{week.state==='Needs Review'&&<p>{t.reviewNeeded}</p>}<button className="primary" onClick={()=>setStep('days')}>{t.returnWeek}</button></section>;
 if(step==='sign')return <section className="card"><h1>{t.signature}</h1><p>{t.signatureHelp}</p>{error&&<p role="alert" className="error">{error}</p>}<Signature t={t} busy={busy} onSign={s=>void sign(s)}/><button className="secondary" disabled={busy} onClick={()=>setStep('days')}>{t.back}</button></section>;
 if(step==='dispute')return <section className="card"><h1>{t.dispute}</h1><label>{t.note}<textarea maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></label>{error&&<p role="alert" className="error">{error}</p>}<button className="primary" disabled={busy||note.trim().length<3} onClick={()=>void dispute()}>{t.submit}</button><button className="secondary" onClick={()=>setStep('days')} disabled={busy}>{t.back}</button></section>;
 return <><section className="hero"><div className="eyebrow">{dateText(week.week,lang)} – {dateText(week.days[6].date,lang)}</div><h1>{t.confirmTitle}</h1><p>{t.review}</p><span className="pill">{stateText(week.locked?'Locked':week.state,t)}</span><p className="deadline">{t.due} · {week.settings.due_tuesday.slice(0,5)} / {t.final} · {week.settings.final_wednesday.slice(0,5)}</p></section>
 <div className="summary"><div><small>{t.worked}</small><b>{(worked/2).toFixed(1)}</b></div><div><small>{t.available}</small><b>{(week.availablePto/2).toFixed(1)}</b></div><div><small>{t.requested}</small><b>{(pto/2).toFixed(1)}</b></div></div>
 {week.state==='Submitted'&&<div className="notice">{t.confirmLead}</div>}{tooMuch&&<div role="alert" className="error">{t.ptoTooHigh}</div>}{error&&<div role="alert" className="error">{error}</div>}
 <div className="day-grid">{days.map((d,i)=><section className="day-card" key={d.date}><div className="day-heading"><h2>{t.dayNames[i]}</h2><span>{dateText(d.date,lang)}</span></div>{!week.eligible[i]?<p className="muted">{t.notEmployed}</p>:<><div className="segments" role="group" aria-label={t.dayNames[i]}>{[[2,t.full],[1,t.half],[0,t.off]].map(([v,label])=><button key={v} aria-pressed={d.workUnits===v} disabled={!editable} className={d.workUnits===v?'selected':''} onClick={()=>edit(i,{workUnits:Number(v),ptoUnits:Math.min(d.ptoUnits,2-Number(v)),minutes:Number(v)===0?null:d.minutes})}>{label}</button>)}</div>{d.workUnits!==2&&<div className="pto"><label className="check"><input type="checkbox" checked={d.ptoUnits>0} disabled={!editable} onChange={e=>edit(i,{ptoUnits:e.target.checked?2-d.workUnits:0})}/>{t.pto}</label>{d.ptoUnits>0&&<><div className="row">{[1,2].filter(u=>u<=2-d.workUnits).map(u=><button key={u} aria-pressed={u===d.ptoUnits} className={u===d.ptoUnits?'selected compact':'secondary compact'} disabled={!editable} onClick={()=>edit(i,{ptoUnits:u})}>{u===1?t.ptoHalf:t.ptoFull}</button>)}</div><small>{t.pending}</small></>}</div>}{week.settings.track_hours&&d.workUnits>0&&<label>{t.hours}<input type="number" min="0" max="24" step="0.25" disabled={!editable} value={d.minutes==null?'':d.minutes/60} onChange={e=>edit(i,{minutes:e.target.value===''?null:Math.round(Number(e.target.value)*60)})}/></label>}</>}</section>)}</div>
 {changed&&<label className="card">{t.changedLead}<textarea value={note} maxLength={1000} onChange={e=>setNote(e.target.value)} aria-label={t.note}/></label>}
 {editable?<div className="bottom-action"><button className="primary" disabled={tooMuch||changed&&note.trim().length<3} onClick={()=>setStep('sign')}>{t.confirm}</button>{week.state==='Submitted'&&<button className="secondary" onClick={()=>setStep('dispute')}>{t.dispute}</button>}</div>:<div className="notice">{stateText(week.state,t)} · {t.recorded}</div>}</>
}
function Signature({t,busy,onSign}:{t:W;busy:boolean;onSign:(x:Strokes)=>void}){
 const canvas=useRef<HTMLCanvasElement>(null),strokes=useRef<Strokes>([]),drawing=useRef(false),[ink,setInk]=useState(false);
 function point(e:React.PointerEvent):Point{const r=e.currentTarget.getBoundingClientRect();return [Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))]}
 function draw(){const c=canvas.current;if(!c)return;const ctx=c.getContext('2d');if(!ctx)return;ctx.clearRect(0,0,c.width,c.height);ctx.strokeStyle='#16171b';ctx.lineWidth=4;ctx.lineCap='round';ctx.lineJoin='round';for(const s of strokes.current){ctx.beginPath();s.forEach((p,i)=>i===0?ctx.moveTo(p[0]*c.width,p[1]*c.height):ctx.lineTo(p[0]*c.width,p[1]*c.height));ctx.stroke()}}
 return <><canvas ref={canvas} width={800} height={240} aria-label={t.signature} onPointerDown={e=>{if(busy||strokes.current.length>=16)return;drawing.current=true;e.currentTarget.setPointerCapture(e.pointerId);strokes.current.push([point(e)]);draw()}} onPointerMove={e=>{if(!drawing.current)return;const s=strokes.current[strokes.current.length-1];if(s.length<500)s.push(point(e));draw();setInk(strokes.current.some(s=>s.length>1&&s.some(p=>p[0]!==s[0][0]||p[1]!==s[0][1])))}} onPointerUp={()=>{drawing.current=false}} onPointerCancel={()=>{drawing.current=false}}/><button className="secondary" disabled={busy} onClick={()=>{strokes.current=[];setInk(false);draw()}}>{t.clear}</button><button className="primary" disabled={!ink||busy} onClick={()=>onSign(strokes.current.filter(s=>s.length>=2))}>{busy?t.sending:t.submit}</button>{!ink&&<p className="muted">{t.signatureRequired}</p>}</>
}
function CrewView({session,t,lang}:{session:Session;t:W;lang:Lang}){
 const [crew,setCrew]=useState<Crew|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState(''),[target,setTarget]=useState('MS-009'),[link,setLink]=useState(''),[copied,setCopied]=useState(false);
 async function load(){setLoading(true);try{setCrew(await api<Crew>('crew/'+session.week));setError('')}catch(e){setError(errText(e,t,lang))}finally{setLoading(false)}}
 useEffect(()=>{void load()},[session.id,session.week]);
 if(loading)return <div className="card" role="status">{t.loading}</div>;
 if(!crew)return <div className="card"><p className="error">{error}</p><button className="secondary" onClick={()=>void load()}>{t.retry}</button></div>;
 const editable=crew.members.filter(m=>m.state==='Draft');
 const ready=editable.length>0&&editable.every(m=>m.days.filter(d=>m.allowed.includes(d.date)).every(d=>d.workUnits!==null));
 function fill(){setCrew(old=>old?{...old,members:old.members.map(m=>m.state!=='Draft'?m:{...m,days:m.days.map((d,i)=>m.allowed.includes(d.date)&&d.workUnits===null?{...d,workUnits:i<5?2:0}:d)})}:old)}
 function cycle(id:string,date:string){setCrew(old=>old?{...old,members:old.members.map(m=>m.id!==id?m:{...m,days:m.days.map(d=>d.date!==date?d:{...d,workUnits:d.workUnits===null?2:d.workUnits===2?1:d.workUnits===1?0:2})})}:old)}
 async function submit(){setBusy(true);setError('');setSuccess('');try{
  const response=await api<{members:{state:string}[]}>('crew/'+session.week,{members:editable.map(m=>({id:m.id,days:m.days.filter(d=>m.allowed.includes(d.date)).map(d=>({date:d.date,workUnits:d.workUnits}))}))});
  setSuccess(response.members.some(m=>m.state==='Draft')?t.crewPartial:t.crewSuccess);await load();
 }catch(e){setError(errText(e,t,lang))}finally{setBusy(false)}}
 async function makeLink(){setBusy(true);setError('');setLink('');setCopied(false);try{const r=await api<{link:string}>('staging/link',{id:target,week:session.week});setLink(r.link)}catch(e){setError(errText(e,t,lang))}finally{setBusy(false)}}
 return <><section className="hero"><p className="eyebrow">{dateText(session.week,lang)}</p><h1>{t.crewTitle}</h1><p>{t.crewHelp}</p></section>{error&&<div className="error" role="alert">{error}</div>}{success&&<div className="success-note" role="status">✓ {success}</div>}
 {crew.members.length===0?<section className="card">{t.crewEmpty}</section>:<><div className="row"><button className="secondary" disabled={busy||!editable.length} onClick={fill}>{t.fill}</button><div className="mini-stat"><small>{t.crewTotal}</small><b>{(crew.members.reduce((a,m)=>a+m.days.reduce((s,d)=>s+(d.workUnits??0),0),0)/2).toFixed(1)}</b></div></div>
 <div className="table-wrap" tabIndex={0} aria-label={t.crew}><table><thead><tr><th scope="col">{t.employee}</th>{t.shortDays.map((d,i)=><th scope="col" key={i}>{d}</th>)}</tr></thead><tbody>{crew.members.map(m=><tr key={m.id}><th scope="row"><span>{m.name}</span><small>{stateText(m.state,t)}</small></th>{m.days.map((d,i)=><td key={d.date}><button className={'cell '+(d.workUnits===2?'full':d.workUnits===1?'half':d.workUnits===0?'off':'unset')} disabled={m.state!=='Draft'||!m.allowed.includes(d.date)||busy} onClick={()=>cycle(m.id,d.date)} aria-label={m.name+', '+t.dayNames[i]+': '+(!m.allowed.includes(d.date)?t.notAssigned:d.workUnits===2?t.full:d.workUnits===1?t.half:d.workUnits===0?t.off:t.unset)}>{!m.allowed.includes(d.date)?'×':d.workUnits===2?'1':d.workUnits===1?'½':d.workUnits===0?'0':'—'}</button></td>)}</tr>)}</tbody></table></div>
 <div className="bottom-action"><button className="primary" disabled={!ready||busy} onClick={()=>void submit()}>{busy?t.sending:t.crewSubmit}</button>{!ready&&editable.length>0&&<small>{t.crewIncomplete}</small>}</div></>}
 {session.role==='Owner'&&<section className="card"><h2>{t.requestLink}</h2><p>{t.linkHelp}</p><label>{t.id}<input value={target} onChange={e=>setTarget(e.target.value.toUpperCase())}/></label><button className="secondary" disabled={busy||!/^MS-\d{3,}$/.test(target)} onClick={()=>void makeLink()}>{t.requestLink}</button>{link&&<><p role="status">{t.linkGenerated}</p><a className="primary" href={link}>{t.linkReady}</a><button className="secondary" onClick={()=>void navigator.clipboard.writeText(link).then(()=>setCopied(true)).catch(()=>setError(t.error))}>{copied?t.copied:t.copyLink}</button></>}</section>}</>
}
createRoot(document.getElementById('root')!).render(<App/>);
if('serviceWorker' in navigator)window.addEventListener('load',()=>{void navigator.serviceWorker.register('/sw.js').catch(()=>{})});
