import type {Pool,PoolClient} from 'pg';
import {magicToken,digest,loginCode,codeHash} from './auth';
import {completedWeek,localStamp} from './domain';
export interface MessageProvider{
 send(message:{employeeId:string;channel:'sms'|'email';text:string}):Promise<void>;
}
// Only synthetic IDs are used. No telephone numbers, email addresses or external sends.
export class StagingProvider implements MessageProvider{
 constructor(private log:(s:string)=>void){}
 async send(m:{employeeId:string;channel:'sms'|'email';text:string}){this.log(JSON.stringify({mode:'staging',...m}))}
}
export async function issueMagic(c:PoolClient,id:string,week:string,secret:string,origin:string):Promise<string>{
 const token=magicToken(secret);
 await c.query("INSERT INTO login_tokens(token_hash,employee_id,purpose,week_start,expires_at) VALUES($1,$2,'weekly-confirm',$3,now()+interval '7 days')",[digest(token),id,week]);
 return origin+'/#confirm='+encodeURIComponent(token);
}
export async function issueCode(c:PoolClient,id:string,secret:string):Promise<string>{
 const code=loginCode();
 await c.query("UPDATE login_tokens SET consumed_at=now() WHERE employee_id=$1 AND purpose='login' AND consumed_at IS NULL",[id]);
 await c.query("INSERT INTO login_tokens(token_hash,employee_id,purpose,expires_at) VALUES($1,$2,'login',now()+interval '10 minutes')",[codeHash(id,code,secret)]);
 return code;
}
export async function weeklyReminder(pool:Pool,now:Date,provider:MessageProvider,secret:string,origin:string):Promise<number>{
 const stamp=localStamp(now),date=stamp.slice(0,10);
 const weekday=new Date(date+'T00:00:00Z').getUTCDay();
 if(weekday!==2||stamp.slice(11,16)<'15:00')return 0;
 const week=completedWeek(now);
 const {rows}=await pool.query("SELECT id FROM employees WHERE hired_on<=$1::date+6 AND (inactive_on IS NULL OR inactive_on>$1::date)",[week]);
 let sent=0;
 for(const row of rows){
  const c=await pool.connect();try{
   await c.query('BEGIN');
   await c.query("INSERT INTO payroll_weeks(week_start,due_at,final_at) SELECT $1,($1::date+8+due_tuesday) AT TIME ZONE timezone,($1::date+9+final_wednesday) AT TIME ZONE timezone FROM company_settings ON CONFLICT DO NOTHING",[week]);
   const k='weekly:'+week+':'+row.id;
   const q=await c.query("INSERT INTO notifications(employee_id,week_start,kind,scheduled_at,dedupe_key) VALUES($1,$2,'weekly-confirm',now(),$3) ON CONFLICT DO NOTHING RETURNING id",[row.id,week,k]);
   if(q.rowCount){
    const link=await issueMagic(c,row.id,week,secret,origin);
    await provider.send({employeeId:row.id,channel:'sms',text:'Confirm your Miller’s ONE workweek: '+link});
    await c.query("UPDATE notifications SET status='Stubbed' WHERE id=$1",[q.rows[0].id]);sent++;
   }
   await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
 }
 return sent;
}
