import {Pool, PoolClient, types} from 'pg';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
types.setTypeParser(1082,v=>v);
export async function tx<T>(pool:Pool, fn:(c:PoolClient)=>Promise<T>):Promise<T>{
 const c=await pool.connect();
 try{await c.query('BEGIN');const out=await fn(c);await c.query('COMMIT');return out}
 catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
export async function migrate(pool:Pool):Promise<void>{
 await tx(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(7301301)');
  await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for(const name of ['001_initial.sql','002_confirm_id.sql']){
   if((await c.query('SELECT 1 FROM schema_migrations WHERE name=$1',[name])).rowCount)continue;
   await c.query(await readFile(resolve('migrations',name),'utf8'));
   await c.query('INSERT INTO schema_migrations(name) VALUES($1)',[name]);
  }
 });
}
export async function seedStaging(pool:Pool,pinHash:()=>string):Promise<void>{
 await tx(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(7301302)');
  await c.query(await readFile(resolve('migrations','seed_staging.sql'),'utf8'));
  for(const {id} of (await c.query('SELECT id FROM employees')).rows){
   await c.query('INSERT INTO auth_credentials(employee_id,pin_hash) VALUES($1,$2) ON CONFLICT(employee_id) DO NOTHING',[id,pinHash()]);
  }
 });
}
