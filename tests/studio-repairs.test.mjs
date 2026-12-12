import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {studioSchema} from '../src/lib/studio-schema.ts';
import {capacitySchema, saveTimedRequest} from '../src/lib/booking-availability.ts';
import {resolveRequest} from '../src/lib/studio-requests.ts';
import {bookRepair} from '../src/lib/studio-repairs.ts';
import {parseStudioCommand} from '../src/lib/studio-validation.ts';
import {saveStudioCommand, studioSnapshot} from '../src/lib/studio-store.ts';

const created=Date.parse('2026-10-23T12:00:00Z');
const visit=Date.parse('2026-10-26T14:00:00Z'); // Mon 10:00 Toronto
const H=3600000,D=86400000;
async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);for(const s of studioSchema)sql.exec(s);for(const s of capacitySchema)sql.exec(s);
 return {sql,db};
}
async function completedVisit(sql,db){
 const lead=(await saveTimedRequest(db,{name:'Fictional Client',phone:'+14165550123',contactMethod:'text',notes:'',leadSource:'direct',preferredDate:'2026-10-26',preferredTime:'10:00',details:{selection:{serviceName:'Gel manicure',total:60,lines:[],shape:''},links:[],images:[]}},created)).id;
 const r=await resolveRequest(db,{leadId:lead,outcome:'confirm',priceCents:null},'staff',created+1000);
 sql.prepare("UPDATE studio_appointments SET status='completed' WHERE id=?").run(r.id);
 return r.id;
}

test('a completed visit gets one free repair within a week, at no charge', async()=>{
 const {sql,db}=await database();
 const id=await completedVisit(sql,db);
 const r=await bookRepair(db,{appointmentId:id,start:visit+3*D,duration:60},'staff',visit+D);
 const a=sql.prepare('SELECT * FROM studio_appointments WHERE id=?').get(r.id);
 assert.equal(a.price_cents,0);assert.equal(a.service_name,'Free repair');assert.equal(a.end_at-a.start_at,H);assert.equal(a.status,'confirmed');
 assert.equal(sql.prepare("SELECT active FROM studio_services WHERE name='Free repair'").get().active,0,'repairs stay off the public menu');
 await assert.rejects(bookRepair(db,{appointmentId:id,start:visit+4*D,duration:30},'staff',visit+D),/already booked/);
 await assert.rejects(bookRepair(db,{appointmentId:r.id,start:visit+4*D,duration:30},'staff',visit+D),/completed/);
 sql.prepare("UPDATE studio_appointments SET status='cancelled' WHERE id=?").run(r.id);
 const again=await bookRepair(db,{appointmentId:id,start:visit+4*D,duration:30},'staff',visit+D);
 assert.ok(again.id,'a cancelled repair can be rebooked');
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_services WHERE name='Free repair'").get().n,1);
 sql.close();
});

test('repairs follow the rules: completed only, one week, no clashes', async()=>{
 const {sql,db}=await database();
 const id=await completedVisit(sql,db);
 await assert.rejects(bookRepair(db,{appointmentId:id,start:visit+9*D,duration:60},'staff',visit+8*D),/repair week ended/);
 await assert.rejects(bookRepair(db,{appointmentId:id,start:visit-D,duration:60},'staff',visit+D),/not passed/);
 sql.prepare("UPDATE studio_appointments SET status='confirmed' WHERE id=?").run(id);
 await assert.rejects(bookRepair(db,{appointmentId:id,start:visit+2*D,duration:60},'staff',visit+D),/completed/);
 sql.prepare("UPDATE studio_appointments SET status='completed' WHERE id=?").run(id);
 sql.prepare("INSERT INTO studio_blocks(id,version,start_at,end_at,label) VALUES('b',1,?,?,'Away')").run(visit+2*D,visit+2*D+2*H);
 await assert.rejects(bookRepair(db,{appointmentId:id,start:visit+2*D+H,duration:60},'staff',visit+D),/already booked/);
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_appointments").get().n,1,'nothing half-saved');
 sql.close();
});

test('the snapshot shows what was paid and which visits are repairs', async()=>{
 const {sql,db}=await database();
 const id=await completedVisit(sql,db);
 await saveStudioCommand(parseStudioCommand({action:'payment.record',appointmentId:id,amountCents:2000,method:'cash'}),db,'staff');
 const cmd=parseStudioCommand({action:'repair.book',appointmentId:id,date:'2099-01-01',time:'10:00',duration:'45'});
 assert.equal(cmd.duration,45);
 assert.throws(()=>parseStudioCommand({action:'repair.book',appointmentId:id,date:'2099-01-01',time:'10:00',duration:'500'}));
 await bookRepair(db,{appointmentId:id,start:visit+2*D,duration:45},'staff',visit+D);
 const snap=await studioSnapshot(db,'2026-10-26','',1);
 const orig=snap.appointments.find(a=>a.id===id),rep=snap.appointments.find(a=>a.id!==id);
 assert.equal(orig.paid_cents,2000);assert.equal(orig.price_cents,6000);assert.equal(orig.repairs,1);
 assert.equal(rep.repair_of,id);assert.equal(rep.paid_cents,0);
 sql.close();
});
