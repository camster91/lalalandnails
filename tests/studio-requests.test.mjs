import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {studioSchema} from '../src/lib/studio-schema.ts';
import {capacitySchema, saveTimedRequest} from '../src/lib/booking-availability.ts';
import {resolveRequest} from '../src/lib/studio-requests.ts';
import {parseStudioCommand} from '../src/lib/studio-validation.ts';
import {saveStudioCommand} from '../src/lib/studio-store.ts';

const created=Date.parse('2026-10-23T12:00:00Z');
async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);for(const s of studioSchema)sql.exec(s);for(const s of capacitySchema)sql.exec(s);
 return {sql,db};
}
const selection={serviceName:'Structured gel manicure',total:65,lines:[{label:'Structured gel manicure',amount:55},{label:'short length',amount:10}],shape:'Almond'};
async function request(db,date='2026-10-26',time='10:00',phone='+14165550123',details=selection,at=created){
 return (await saveTimedRequest(db,{name:'Fictional Client',phone,contactMethod:'text',notes:'Nude please',leadSource:'direct',preferredDate:date,preferredTime:time,details:details?{selection:details,links:[],images:[]}:undefined},at)).id;
}
const count=(sql,t)=>sql.prepare(`SELECT count(*) n FROM ${t}`).get().n;

test('confirm makes the client, a private service and the appointment in one step, with no service menu', async()=>{
 const {sql,db}=await database();
 const id=await request(db);
 assert.equal(count(sql,'studio_services'),0);
 const r=await resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',created+1000);
 const a=sql.prepare('SELECT * FROM studio_appointments WHERE id=?').get(r.id);
 assert.equal(a.status,'confirmed');assert.equal(a.price_cents,6500);assert.equal(a.local_date,'2026-10-26');
 assert.equal(a.end_at-a.start_at,7200000);assert.match(a.notes,/Almond/);
 const c=sql.prepare('SELECT * FROM studio_clients').get();assert.equal(c.phone,'+14165550123');assert.equal(c.name,'Fictional Client');
 const s=sql.prepare('SELECT * FROM studio_services').get();assert.equal(s.active,0);assert.equal(s.name,'Structured gel manicure');
 const l=sql.prepare('SELECT status,capacity_released FROM booking_requests WHERE id=?').get(id);assert.equal(l.status,'confirmed');assert.equal(l.capacity_released,1);
 assert.equal(count(sql,'studio_activity'),1);
 sql.close();
});

test('confirming twice never makes a second appointment or a second client', async()=>{
 const {sql,db}=await database();
 const id=await request(db);
 const a=await resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:7000},'staff',created+1000);
 const b=await resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:7000},'staff',created+2000);
 assert.equal(b.id,a.id);assert.equal(b.already,true);
 assert.equal(count(sql,'studio_appointments'),1);assert.equal(count(sql,'studio_clients'),1);assert.equal(count(sql,'studio_activity'),1);
 sql.close();
});

test('returning clients and existing services are reused', async()=>{
 const {sql,db}=await database();
 const first=await request(db,'2026-10-26');const second=await request(db,'2026-10-27','12:00','(416) 555-0123');
 await resolveRequest(db,{leadId:first,outcome:'confirm',priceCents:null},'staff',created+1000);
 await resolveRequest(db,{leadId:second,outcome:'confirm',priceCents:null},'staff',created+1000);
 assert.equal(count(sql,'studio_clients'),1);assert.equal(count(sql,'studio_services'),1);assert.equal(count(sql,'studio_appointments'),2);
 sql.close();
});

test('a request with no estimate needs a price; an agreed price wins over the estimate', async()=>{
 const {sql,db}=await database();
 const id=await request(db,'2026-10-26','10:00','+14165550123',{serviceName:'Not sure — help me choose',total:null,lines:[]});
 await assert.rejects(resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',created+1000),/Enter the agreed price/);
 const r=await resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:8250},'staff',created+1000);
 assert.equal(sql.prepare('SELECT price_cents FROM studio_appointments WHERE id=?').get(r.id).price_cents,8250);
 sql.close();
});

test('past requests are sorted out by hand: never auto-confirmed, and upcoming ones cannot be marked done', async()=>{
 const {sql,db}=await database();
 const id=await request(db);const after=Date.parse('2026-10-27T12:00:00Z');
 await assert.rejects(resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',after),/date has passed/);
 await assert.rejects(resolveRequest(db,{leadId:id,outcome:'attended',priceCents:null},'staff',created+1000),/still upcoming/);
 const r=await resolveRequest(db,{leadId:id,outcome:'attended',priceCents:null},'staff',after);
 assert.equal(sql.prepare('SELECT status FROM studio_appointments WHERE id=?').get(r.id).status,'completed');
 assert.equal(sql.prepare('SELECT status FROM booking_requests WHERE id=?').get(id).status,'completed');
 const ns=await request(db,'2026-10-28');
 const n=await resolveRequest(db,{leadId:ns,outcome:'no-show',priceCents:null},'staff',Date.parse('2026-10-29T12:00:00Z'));
 assert.equal(sql.prepare('SELECT status FROM studio_appointments WHERE id=?').get(n.id).status,'no-show');
 sql.close();
});

test('not booked releases the day without making an appointment', async()=>{
 const {sql,db}=await database();
 const id=await request(db);
 await resolveRequest(db,{leadId:id,outcome:'not-booked',priceCents:null},'staff',created+1000);
 assert.equal(count(sql,'studio_appointments'),0);
 assert.equal(sql.prepare('SELECT status FROM booking_requests WHERE id=?').get(id).status,'declined');
 await request(db,'2026-10-26','12:00','+14165550199');
 await assert.rejects(resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',created+1000),/not booked/);
 sql.close();
});

test('a clash with other booked time is refused and nothing is half-saved', async()=>{
 const {sql,db}=await database();
 const id=await request(db);
 sql.exec('DROP TRIGGER studio_block_request_insert'); // simulate older data that predates the request guard
 sql.prepare("INSERT INTO studio_blocks(id,version,start_at,end_at,label) VALUES('b',1,?,?,'Personal')").run(Date.parse('2026-10-26T14:30:00Z'),Date.parse('2026-10-26T15:30:00Z'));
 await assert.rejects(resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',created+1000),/already booked/);
 assert.equal(count(sql,'studio_appointments'),0);assert.equal(count(sql,'studio_clients'),0);assert.equal(count(sql,'studio_services'),0);
 assert.equal(sql.prepare('SELECT status FROM booking_requests WHERE id=?').get(id).status,'pending');
 sql.close();
});

test('the studio API command validates outcome, price and request id', async()=>{
 assert.throws(()=>parseStudioCommand({action:'request.resolve',leadId:'nope',outcome:'confirm'}));
 assert.throws(()=>parseStudioCommand({action:'request.resolve',leadId:crypto.randomUUID(),outcome:'maybe'}));
 assert.throws(()=>parseStudioCommand({action:'request.resolve',leadId:crypto.randomUUID(),outcome:'confirm',price:'-5'}));
 const c=parseStudioCommand({action:'request.resolve',leadId:crypto.randomUUID(),outcome:'confirm',price:'65.5'});
 assert.equal(c.priceCents,6550);
 const {sql,db}=await database();
 const d=new Date(Date.now()+14*864e5);while([0,6].includes(d.getUTCDay()))d.setUTCDate(d.getUTCDate()+1);
 const id=await request(db,d.toISOString().slice(0,10),'10:00','+14165550123',selection,Date.now());
 const r=await saveStudioCommand(parseStudioCommand({action:'request.resolve',leadId:id,outcome:'confirm'}),db,'staff');
 assert.ok(r.id);sql.close();
});

test('a booking made from a request keeps its private service when rescheduled, but new bookings still need an active one', async()=>{
 const {sql,db}=await database();
 const day=n=>{const d=new Date(Date.now()+n*864e5);while([0,6].includes(d.getUTCDay()))d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);};
 const first=day(14),later=day(21);
 const id=await request(db,first,'10:00','+14165550123',selection,Date.now());
 const r=await saveStudioCommand(parseStudioCommand({action:'request.resolve',leadId:id,outcome:'confirm'}),db,'staff');
 const a=sql.prepare('SELECT * FROM studio_appointments WHERE id=?').get(r.id);
 assert.equal(sql.prepare('SELECT active FROM studio_services WHERE id=?').get(a.service_id).active,0);
 await saveStudioCommand(parseStudioCommand({action:'appointment.save',id:a.id,version:a.version,clientId:a.client_id,serviceId:a.service_id,date:later,time:'11:00',notes:'Moved'}),db,'staff');
 const moved=sql.prepare('SELECT * FROM studio_appointments WHERE id=?').get(a.id);
 assert.equal(moved.local_date,later);assert.equal(moved.service_id,a.service_id);assert.equal(moved.notes,'Moved');
 await assert.rejects(saveStudioCommand(parseStudioCommand({action:'appointment.save',clientId:a.client_id,serviceId:a.service_id,date:day(28),time:'10:00'}),db,'staff'),/active client and a configured service/);
 sql.close();
});
