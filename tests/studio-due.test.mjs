import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {studioSchema} from '../src/lib/studio-schema.ts';
import {capacitySchema} from '../src/lib/booking-availability.ts';
import {studioSnapshot} from '../src/lib/studio-store.ts';

async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);for(const s of studioSchema)sql.exec(s);for(const s of capacitySchema)sql.exec(s);
 return {sql,db};
}
test('due-for-a-visit lists past clients with nothing booked, and never sends anything', async()=>{
 const {sql,db}=await database();const D=86400000,now=Date.now();
 sql.prepare("INSERT INTO studio_services(id,version,name,category,price_cents,duration,active) VALUES('s',1,'Gel','x',6000,120,0)").run();
 const client=(id,phone)=>sql.prepare("INSERT INTO studio_clients(id,version,created_at,name,phone) VALUES(?,1,1,?,?)").run(id,'Client '+id,phone);
 let n=0;const appt=(c,base,status,price=6000)=>{const start=base+n*3*3600000;return sql.prepare("INSERT INTO studio_appointments(id,version,client_id,service_id,start_at,end_at,blocked_until,service_name,price_cents,status) VALUES(?,1,?,'s',?,?,?,'Gel',?,?)").run('a'+(n++),c,start,start+7200000,start+7200000,price,status);};
 client('due','+14165550001');appt('due',now-30*D,'completed');
 client('booked','+14165550002');appt('booked',now-30*D,'completed');appt('booked',now+5*D,'confirmed');
 client('recent','+14165550003');appt('recent',now-10*D,'completed');
 client('old','+14165550004');appt('old',now-200*D,'completed');
 client('nophone',null);appt('nophone',now-30*D,'completed');
 client('repaironly','+14165550005');appt('repaironly',now-30*D,'completed',0);
 const snap=await studioSnapshot(db,new Date().toISOString().slice(0,10),'',1);
 assert.deepEqual(snap.dueClients.map(c=>c.id),['due']);
 assert.equal(sql.prepare('SELECT count(*) n FROM studio_activity').get().n,0);
 sql.close();
});
