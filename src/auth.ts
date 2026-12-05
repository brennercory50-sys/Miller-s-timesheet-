import {createHash,createHmac,randomBytes,randomInt,scryptSync,timingSafeEqual} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {FastifyReply,FastifyRequest} from 'fastify';
import {Role} from './domain';
export type Actor={id:string;display_name:string;role:Role;department:string;language:'en'|'es';restricted_week:string|null;tokenHash:string};
export class HttpError extends Error{constructor(public statusCode:number,message:string){super(message)}}
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const opaque=()=>randomBytes(32).toString('base64url');
const mac=(s:string,secret:string)=>createHmac('sha256',secret).update(s).digest('base64url');
function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
export function hashPin(pin:string,secret:string,salt=randomBytes(16).toString('hex')):string{
 return salt+':'+scryptSync(mac(pin,secret),salt,32).toString('hex');
}
export function validPin(pin:string,stored:string,secret:string):boolean{
 const [salt]=stored.split(':');return !!salt&&equal(hashPin(pin,secret,salt),stored);
}
export function magicToken(secret:string):string{const raw=opaque();return raw+'.'+mac(raw,secret)}
export function verifyMagic(token:string,secret:string):boolean{
 const [raw,signature,extra]=token.split('.');
 return !extra&&!!raw&&!!signature&&raw.length===43&&equal(signature,mac(raw,secret));
}
export function loginCode():string{return String(randomInt(0,1000000)).padStart(6,'0')}
export function codeHash(id:string,code:string,secret:string):string{return digest(mac(id+':'+code,secret))}
export async function newSession(c:PoolClient,id:string,week:string|null=null):Promise<string>{
 const raw=opaque();await c.query("INSERT INTO sessions(token_hash,employee_id,expires_at,restricted_week) VALUES($1,$2,now()+CASE WHEN $3::date IS NULL THEN interval '90 days' ELSE interval '7 days' END,$3)",[digest(raw),id,week]);return raw;
}
export function setSession(reply:FastifyReply,raw:string,secure:boolean,restricted:boolean){
 reply.setCookie('ms_session',raw,{path:'/',httpOnly:true,secure,sameSite:'strict',maxAge:(restricted?7:90)*86400});
}
export async function sessionActor(pool:Pool,req:FastifyRequest):Promise<Actor>{
 const raw=req.cookies.ms_session;if(!raw||raw.length!==43)throw new HttpError(401,'Sign in to continue');
 const h=digest(raw);
 const {rows}=await pool.query("SELECT e.id,e.display_name,e.role,e.department,e.language,s.restricted_week FROM sessions s JOIN employees e ON e.id=s.employee_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND (e.inactive_on IS NULL OR e.inactive_on>(now() AT TIME ZONE 'America/New_York')::date)",[h]);
 if(!rows[0])throw new HttpError(401,'Session expired');
 return {...rows[0],tokenHash:h} as Actor;
}
export function requireCrewAccess(a:Actor){
 if(a.restricted_week||!['Crew Lead','Office','Owner'].includes(a.role))throw new HttpError(403,'Crew access required');
}
export function requireWeekAccess(a:Actor,week:string){
 if(a.restricted_week&&a.restricted_week!==week)throw new HttpError(403,'This link is for a different week');
}
