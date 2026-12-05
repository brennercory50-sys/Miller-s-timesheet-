import {Pool} from 'pg';
import {migrate,seedStaging} from './db';
import {hashPin} from './auth';
import {buildApp} from './api';
import {StagingProvider,weeklyReminder} from './messages';
async function main(){
 if(process.env.APP_MODE!=='staging')throw new Error('Checkpoint build may run only in staging');
 const secret=process.env.APP_SECRET??'',database=process.env.DATABASE_URL??'';
 if(secret.length<32||!database)throw new Error('Staging credentials are not configured');
 const origin=process.env.PUBLIC_ORIGIN??(process.env.RAILWAY_PUBLIC_DOMAIN?'https://'+process.env.RAILWAY_PUBLIC_DOMAIN:'http://localhost:3000');
 const pool=new Pool({connectionString:database,max:8,connectionTimeoutMillis:10000});
 await migrate(pool);await seedStaging(pool,()=>hashPin('2468',secret));
 const provider=new StagingProvider(s=>console.log(s));
 const app=await buildApp(pool,{secret,origin,secure:origin.startsWith('https:'),serveUi:true},provider);
 await app.listen({host:'0.0.0.0',port:Number(process.env.PORT??3000)});
 console.log(JSON.stringify({event:'listening',mode:'staging'}));
 let running=false;
 const tick=async()=>{if(running)return;running=true;try{await weeklyReminder(pool,new Date(),provider,secret,origin)}catch{console.error(JSON.stringify({event:'reminder_failed'}))}finally{running=false}};
 const timer=setInterval(()=>void tick(),60000);void tick();
 const close=async()=>{clearInterval(timer);await app.close();await pool.end()};
 process.once('SIGTERM',()=>void close());process.once('SIGINT',()=>void close());
}
main().catch(()=>{console.error(JSON.stringify({event:'startup_failed'}));process.exit(1)});
