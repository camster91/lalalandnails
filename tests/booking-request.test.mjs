import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {initializeStudio} from '../src/lib/studio-schema.ts';
import {handleBookingRequest} from '../src/lib/booking-request.ts';
import {bookingDetails,bookingInspiration} from '../src/lib/booking-details.ts';
import {monthAvailability} from '../src/lib/booking-availability.ts';
async function setup(){
 const sql=new DatabaseSync(':memory:');
 const prepare=(query,params=[])=>({bind:(...v)=>prepare(query,v.map(x=>x instanceof ArrayBuffer?new Uint8Array(x):x)),first:async()=>sql.prepare(query).get(...params)||null,all:async()=>{const results=sql.prepare(query).all(...params);return {results,meta:sql.prepare("SELECT changes() AS changes").get()}},run:async()=>({meta:sql.prepare(query).run(...params)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.all());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);await initializeStudio(db);const sent=[];
 return {sql,db,sent,dependencies:{db,ready:async()=>{},allowDraft:true,send:async message=>{sent.push(message);}}};
}
const date=()=>{const d=new Date();d.setUTCDate(d.getUTCDate()+3);while([0,6].includes(d.getUTCDay()))d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);};
function request(overrides={},image=true){
 const form=new FormData();for(const [k,v] of Object.entries({name:'Fictional QA client',phone:'4165550123',contactMethod:'text',consent:'on',preferredDate:date(),preferredTime:'10:00',package:'structured',length:'medium',art:'2',inspirationLinks:'https://pin.it/fictional-qa',...overrides}))form.set(k,v);
 if(image)form.append('inspirationImages',new File([readFileSync(new URL('./fixtures/inspiration.jpg',import.meta.url))],'nails.jpg',{type:'image/jpeg'}));
 return new Request('https://example.com/api/bookings',{method:'POST',headers:{'CF-Connecting-IP':'192.0.2.1'},body:form});
}
test('complete request saves the server estimate, private inspiration and review notification once',async()=>{
 const {sql,db,sent,dependencies}=await setup();
 const response=await handleBookingRequest(request({total:'1'}),{...dependencies,allowDraft:false});assert.equal(response.status,201);
 const result=await response.json(),details=await bookingDetails(db,result.id);
 assert.equal(details.selection.total,105);assert.deepEqual(details.links,['https://pin.it/fictional-qa']);assert.equal(details.images.length,1);
 const image=await bookingInspiration(db,details.images[0].url.split('/').at(-1));assert.equal(image.mime,'image/jpeg');assert.ok(image.image.length>0);
 assert.equal(sent.length,1);assert.equal(sent[0].to,'bianca@ashbi.ca');assert.match(sent[0].text,/105\.00 CAD/);assert.doesNotMatch(sent[0].text,/pin\.it|api\/admin\/inspiration/);
 const available=await monthAvailability(db,date().slice(0,7));assert.deepEqual(available.days.find(d=>d.date===date()).times,[]);
 assert.doesNotMatch(JSON.stringify(available),/Fictional|pin\.it|nails\.jpg|selection/);
 const retry=await handleBookingRequest(request(),dependencies);assert.equal(retry.status,429);assert.equal(sent.length,1);
 assert.equal(sql.prepare('SELECT count(*) n FROM booking_requests').get().n,1);sql.close();
});
test('a stale competing request never creates a second day hold, detail or image',async()=>{
 const {sql,dependencies,sent}=await setup();assert.equal((await handleBookingRequest(request(),dependencies)).status,201);
 assert.equal((await handleBookingRequest(request({phone:'4165550124',preferredTime:'13:00'}),dependencies)).status,409);
 for(const table of ['booking_requests','booking_request_details','booking_inspiration'])assert.equal(sql.prepare(`SELECT count(*) n FROM ${table}`).get().n,1);
 assert.equal(sent.length,1);sql.close();
});
test('notification failure preserves the request instead of inviting duplicate delivery',async()=>{
 const {sql,dependencies}=await setup();let attempts=0;dependencies.send=async()=>{attempts++;throw Error('Simulated provider outage');};
 assert.equal((await handleBookingRequest(request(),dependencies)).status,201);
 assert.equal((await handleBookingRequest(request(),dependencies)).status,429);assert.equal(attempts,1);
 assert.equal(sql.prepare('SELECT count(*) n FROM booking_requests').get().n,1);sql.close();
});
test('help-me-choose is saved and sent as a consultation without a zero-dollar quote',async()=>{
 const {db,sql,dependencies,sent}=await setup();const response=await handleBookingRequest(request({package:'unsure'},false),dependencies);
 assert.equal(response.status,201);const details=await bookingDetails(db,(await response.json()).id);assert.equal(details.selection.total,null);
 assert.match(sent[0].text,/help me choose/);assert.doesNotMatch(sent[0].text,/\$0/);sql.close();
});
test('invalid files cannot create or notify a booking',async()=>{
 const {sql,dependencies,sent}=await setup();
 const form=await request({},false).formData();form.append('inspirationImages',new File(['not an image'],'fake.jpg',{type:'image/jpeg'}));
 const response=await handleBookingRequest(new Request('https://example.com/api/bookings',{method:'POST',headers:{'CF-Connecting-IP':'192.0.2.1'},body:form}),dependencies);
 assert.equal(response.status,400);assert.ok((await response.json()).errors.inspirationImages);assert.equal(sent.length,0);
 assert.equal(sql.prepare('SELECT count(*) n FROM booking_requests').get().n,0);sql.close();
});

test('staff explicitly agrees the final price and rescheduling preserves it before cancellation releases the day',async()=>{
 const {db,sql,dependencies}=await setup();const {saveStudioCommand}=await import('../src/lib/studio-store.ts');const {parseStudioCommand}=await import('../src/lib/studio-validation.ts');
 const save=raw=>saveStudioCommand(parseStudioCommand(raw),db,'fictional-staff');
 const submitted=await handleBookingRequest(request(),dependencies),leadId=(await submitted.json()).id;
 const client=await save({action:'client.save',name:'Fictional QA client',phone:'4165550123'});
 const service=await save({action:'service.save',name:'Structured gel',price:'75',duration:'120',active:true});
 const command={action:'appointment.save',clientId:client.id,serviceId:service.id,leadId,date:date(),time:'10:00'};
 await assert.rejects(save(command),/agreed price/i);
 const appointment=await save({...command,price:'105'});let row=sql.prepare('SELECT * FROM studio_appointments WHERE id=?').get(appointment.id);assert.equal(row.price_cents,10500);
 const serviceRow=sql.prepare('SELECT * FROM studio_services WHERE id=?').get(service.id);
 await save({action:'service.save',id:service.id,version:serviceRow.version,name:'Structured gel',price:'90',duration:'120',active:true});
 const moved=new Date(date()+'T12:00Z');moved.setUTCDate(moved.getUTCDate()+1);while([0,6].includes(moved.getUTCDay()))moved.setUTCDate(moved.getUTCDate()+1);const movedDate=moved.toISOString().slice(0,10);
 await save({...command,id:row.id,version:row.version,leadId:undefined,date:movedDate});row=sql.prepare('SELECT * FROM studio_appointments WHERE id=?').get(row.id);assert.equal(row.price_cents,10500);
 const originalAvailability=await monthAvailability(db,date().slice(0,7));assert.equal(originalAvailability.days.find(d=>d.date===date()).times.length,4);
 const movedAvailability=await monthAvailability(db,movedDate.slice(0,7));assert.equal(movedAvailability.days.find(d=>d.date===movedDate).times.length,0);
 await save({action:'appointment.status',id:row.id,version:row.version,status:'cancelled'});
 const available=await monthAvailability(db,movedDate.slice(0,7));assert.equal(available.days.find(d=>d.date===movedDate).times.length,4);
 assert.equal((await bookingDetails(db,leadId)).images.length,1);sql.close();
});

test('only one confirmed save signals a lead, without passing booking data', async () => {
 const {savedBookingTracker} = await import('../src/lib/booking-measurement.ts');
 const {sql, dependencies} = await setup();
 const events = [];
 const track = savedBookingTracker((...args) => events.push(args));
 try {
   for (const input of [{website:'spam.invalid'}, {phone:'invalid'}]) {
     const response = await handleBookingRequest(request(input, false), dependencies);
     track(response.status, await response.json());
   }
   assert.deepEqual(events, []);
   const response = await handleBookingRequest(request({}, false), dependencies);
   const result = await response.json();
   track(response.status, result);
   track(response.status, result);
   const retry = await handleBookingRequest(request({}, false), dependencies);
   track(retry.status, await retry.json());
   assert.deepEqual(events, [[]]);
 } finally { sql.close(); }
});

test('verified pilot client returns on a second device with one waiver and one linked request', async()=>{
 const {db,sql,dependencies}=await setup();
 const {issueChallenge,redeem,sessionClient}=await import('../src/lib/portal-identity.ts');
 const {clientWaiverStatus}=await import('../src/lib/client-waiver.ts');
 const issue=()=>issueChallenge(db,'pilot@example.test','192.0.2.1','test-secret');
 const first=await issue();
 const session=await redeem(db,first.id,first.code,'test-secret',true);
 const client=await sessionClient(db,session.token);
 assert.ok(client);
 assert.equal(await clientWaiverStatus(db,client),'required');
 assert.equal(await redeem(db,first.id,first.link,'test-secret',true),null);
 sql.prepare("INSERT INTO client_waivers VALUES(?,'signed',1,?,'pilot','Sample only','Pilot')").run(client,client);
 const response=await handleBookingRequest(request(),{...dependencies,portalClient:client});
 assert.equal(response.status,201);
 const booking=await response.json();
 assert.equal(sql.prepare('SELECT client_id FROM portal_requests WHERE request_id=?').get(booking.id).client_id,client);
 const second=await issue();
 const other=await redeem(db,second.id,second.link,'test-secret',false);
 assert.equal(await sessionClient(db,other.token),client);
 assert.equal(await clientWaiverStatus(db,client),'signed');
 assert.equal(session.maxAge,90*86400);
 assert.equal(await sessionClient(db,session.token,Date.now()+session.maxAge*1000+1),null);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM studio_clients').get().n,1);
 sql.close();
});

test('staff enrolment links a verified returning client and refuses a shared-address collision',async()=>{
 const {db,sql}=await setup();
 const {enrolReturningClient}=await import('../src/lib/portal-enrolment.ts');
 const {issueChallenge,redeem,sessionClient}=await import('../src/lib/portal-identity.ts');
 const {clientWaiverStatus}=await import('../src/lib/client-waiver.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name,email) VALUES('original',1,1,'Returning','Legacy@example.test'),('other',1,1,'Other','legacy@example.test')");
 await enrolReturningClient(db,'original','legacy@example.test','test-staff');
 await assert.rejects(enrolReturningClient(db,'other','legacy@example.test','test-staff'));
 assert.equal(await clientWaiverStatus(db,'other'),'required');
 const c=await issueChallenge(db,'legacy@example.test','test-network','test-key');
 const session=await redeem(db,c.id,c.link,'test-key',false);
 assert.equal(await sessionClient(db,session.token),'original');
 assert.equal(await clientWaiverStatus(db,'original'),'exempt');
 sql.close();
});

test('warranty survives a full calendar, enforces Toronto midnight and keeps one case per completed visit', async()=>{
 const {sql,db}=await setup();
 const {fileRepair,coveredVisits,appendRepairUpdate,repairUpdates}=await import('../src/lib/repairs.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name) VALUES('c',1,1,'Client'),('x',1,1,'Other')");
 sql.exec("INSERT INTO studio_services(id,version,name,category) VALUES('s',1,'Fill','Gel')");
 const visit=(id,date,status)=>{const start=Date.parse(date+'T14:00:00Z');
 sql.prepare('INSERT INTO studio_appointments(id,version,client_id,service_id,local_date,start_at,end_at,blocked_until,service_name,price_cents,status) VALUES(?,1,?,?,?,?,?,?,?,100,?)').run(id,'c','s',date,start,start+3600000,start+3600000,'Gel',status)};
 visit('v','2026-10-26','completed');visit('cancel','2026-10-27','cancelled');
 const last=Date.parse('2026-11-03T04:59:59.999Z');
 sql.prepare("INSERT INTO studio_blocks VALUES('closure',1,?,?,?,NULL)").run(last-3600000,last+3600000,'Full');
 assert.equal((await coveredVisits(db,'c'))[0].deadline,'2026-11-02');
 assert.equal(await fileRepair(db,'x','v','Thumb','Chip',last),false);
 assert.equal(await fileRepair(db,'c','cancel','Thumb','Chip',last),false);
 assert.equal(await fileRepair(db,'c','v','Thumb','Chip',last+1),false);
 assert.equal(await fileRepair(db,'c','v','Thumb','Chip',last,undefined,'Bianca'),true);
 assert.equal(sql.prepare("SELECT actor FROM studio_activity WHERE action='repair.record-original-contact'").get().actor,'Bianca');
 assert.equal(sql.prepare("SELECT submitted_at FROM studio_repairs WHERE appointment_id='v'").get().submitted_at,last);
 const updateId=crypto.randomUUID();
 assert.equal(await appendRepairUpdate(db,'x','v',updateId,'Other'),false);
 for(let n=0;n<2;n++)assert.equal(await appendRepairUpdate(db,'c','v',updateId,'Additional photo',{bytes:new Uint8Array([1,2]).buffer,mime:'image/jpeg'}),true);
 assert.equal((await repairUpdates(db,'x')).length,0);
 const updates=await repairUpdates(db,'c');assert.equal(updates.length,1);assert.equal(updates[0].has_photo,1);
 assert.equal(await fileRepair(db,'c','v','Duplicate','Duplicate',last+1),true);
 assert.equal(sql.prepare('SELECT description FROM studio_repairs').get().description,'Chip');
 assert.equal((await coveredVisits(db,'x')).length,0);
 sql.close();
});

test('one approved repair books on a regular appointment day and overlapping changes are rejected',async()=>{
 const {sql,db}=await setup();
 const {offerRepairSlot,bookRepairSlot}=await import('../src/lib/repair-slots.ts');
 const {fileRepair}=await import('../src/lib/repairs.ts');
 const {torontoInstant}=await import('../src/lib/studio-validation.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name) VALUES('a',1,1,'A'),('b',1,1,'B')");
 sql.exec("INSERT INTO studio_services(id,version,name,category) VALUES('s',1,'Fill','Gel')");
 const add=(id,client,day,status)=>{const t=torontoInstant(day,'10:00');sql.prepare("INSERT INTO studio_appointments(id,version,client_id,service_id,local_date,start_at,end_at,blocked_until,service_name,price_cents,status) VALUES(?,1,?,'s',?,?,?,?,'Fill',100,?)").run(id,client,day,t,t+7200000,t+7200000,status)};
 add('first','a','2026-11-16','completed');add('second','b','2026-11-17','completed');add('regular','b','2026-11-25','confirmed');
 const filed=torontoInstant('2026-11-18','10:00');
 for(const [id,c] of [['first','a'],['second','b']])assert.ok(await fileRepair(db,c,id,'Left thumb','Chip',filed));
 await assert.rejects(offerRepairSlot(db,'2026-11-25','11:00',filed),/repair_overlap/);
 assert.ok(await offerRepairSlot(db,'2026-11-25','12:00',filed));
 assert.equal(await bookRepairSlot(db,'a','first','2026-11-25',filed),false);
 sql.exec("UPDATE studio_repairs SET status='approved'");
 assert.equal(await bookRepairSlot(db,'b','first','2026-11-25',filed),false);
 const outcomes=await Promise.all([bookRepairSlot(db,'a','first','2026-11-25',filed),bookRepairSlot(db,'b','second','2026-11-25',filed)]);
 assert.equal(outcomes.filter(Boolean).length,1);
 assert.equal(await offerRepairSlot(db,'2026-11-25','13:00',filed),false);
 assert.throws(()=>sql.exec("UPDATE studio_appointments SET blocked_until=blocked_until+60000 WHERE id='regular'"),/booking_day_unavailable/);
 assert.equal(sql.prepare("SELECT status FROM studio_appointments WHERE id='regular'").get().status,'confirmed');
 sql.close();
});

test('membership hold blocks public booking, preserves queue order and skips one occurrence',async()=>{
 const {db,sql}=await setup();
 const {joinList,inviteMember,confirmMemberVisit,moveMemberVisit}=await import('../src/lib/membership.ts');
 const {monthAvailability}=await import('../src/lib/booking-availability.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name) VALUES('member',1,1,'Fixture'),('next',1,1,'Second')");
 sql.exec("INSERT INTO studio_services(id,version,name,category,price_cents,duration,active) VALUES('fill',1,'Fill','Gel',7500,90,1)");
 await joinList(db,'member','Tuesday');
 const original=sql.prepare('SELECT joined FROM studio_memberships').get().joined;
 await joinList(db,'member','Weekday mornings');
 assert.equal(sql.prepare('SELECT joined FROM studio_memberships').get().joined,original);
 await joinList(db,'next','Morning');
 const start=new Date();start.setUTCDate(start.getUTCDate()+10);
 while([0,6].includes(start.getUTCDay()))start.setUTCDate(start.getUTCDate()+1);
 const date=start.toISOString().slice(0,10);
 assert.ok(await inviteMember(db,'member',date,'10:00','fill'));
 assert.equal(await inviteMember(db,'next',date,'11:00','fill'),false);
 const capacity=await monthAvailability(db,date.slice(0,7));
 assert.deepEqual(capacity.days.find(d=>d.date===date).times,[]);
 sql.exec("UPDATE studio_memberships SET state='active' WHERE client_id='member'");
 assert.ok(await confirmMemberVisit(db,'member',date));
 start.setUTCDate(start.getUTCDate()+21);
 const skip=start.toISOString().slice(0,10);
 sql.prepare("INSERT INTO membership_skips VALUES('member',?)").run(skip);
 assert.equal(await confirmMemberVisit(db,'member',skip),false);
 start.setUTCDate(start.getUTCDate()+21);
 assert.ok(await confirmMemberVisit(db,'member',start.toISOString().slice(0,10)));
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM studio_appointments").get().n,2);
 const replacement=new Date(date+'T12:00Z');do{replacement.setUTCDate(replacement.getUTCDate()+1)}while([0,6].includes(replacement.getUTCDay()));
 const visit=sql.prepare('SELECT id FROM studio_appointments WHERE local_date=?').get(date);
 assert.ok(await moveMemberVisit(db,'member',visit.id,replacement.toISOString().slice(0,10),'11:00'));
 assert.equal(sql.prepare('SELECT first_day FROM studio_memberships WHERE client_id=?').get('member').first_day,date);
 assert.equal(sql.prepare('SELECT count(*) n FROM membership_priority WHERE day=?').get(date).n,0);

 sql.close();
});

test('marketing consent is separate from sign-in and preserves withdrawals',async()=>{
 const {sql,db}=await setup();
 const {saveContact,eligibleAudience}=await import('../src/lib/communications.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name) VALUES('a',1,1,'Fixture'); INSERT INTO portal_identities VALUES('fictional@example.test','a')");
 const audience=()=>sql.prepare('SELECT count(*) n'+eligibleAudience('email','all')).get().n;
 assert.equal(audience(),0);
 assert.equal(await saveContact(db,'a','sms',false,true),false);
 assert.ok(await saveContact(db,'a','email',true,false));assert.equal(audience(),1);
 assert.ok(await saveContact(db,'a','email',false,false));assert.equal(audience(),0);
 assert.equal(sql.prepare('SELECT count(*) n FROM consent_history').get().n,2);
 sql.close();
});

test('email webhook retries preserve one inbound message and one correlated hard bounce',async()=>{
 const {db,sql}=await setup();
 const {ingestEmailEvent}=await import('../src/lib/email-events.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name) VALUES('a',1,1,'Example');INSERT INTO portal_identities VALUES('client@example.test','a');INSERT INTO client_messages(event_key,client_id,subject,body,status) VALUES('test','a','Reminder','Reminder','sending')");
 const event={MessageID:'inbound',Subject:'Re: Visit',FromFull:{Email:'Client@example.test'},TextBody:'Thank you'};
 for(let n=0;n<2;n++)await ingestEmailEvent(db,'inbound',event);
 assert.equal(sql.prepare("SELECT count(*) n FROM client_messages WHERE direction='in'").get().n,1);
 const bounce={MessageID:'mail',ID:123,Email:'other@example.test',Inactive:true,Metadata:{studio_message_id:'1'}};
 await ingestEmailEvent(db,'bounce',bounce);
 assert.equal(sql.prepare('SELECT count(*) n FROM studio_email_bounces').get().n,0);
 bounce.Email='client@example.test';
 for(let n=0;n<2;n++)await ingestEmailEvent(db,'bounce',bounce);
 assert.equal(sql.prepare('SELECT count(*) n FROM studio_email_bounces').get().n,1);
 assert.equal(sql.prepare('SELECT status FROM client_messages WHERE id=1').get().status,'bounced');
 sql.close();
});

test('sign out everywhere revokes the client’s sessions and push devices together',async()=>{
 const {sql,db}=await setup();
 const {revokeClientSessions}=await import('../src/lib/portal-identity.ts');
 sql.exec("INSERT INTO studio_clients(id,version,created_at,name) VALUES('a',1,1,'A'),('b',1,1,'B'); INSERT INTO portal_sessions VALUES('one','a',99),('two','a',99),('other','b',99);INSERT INTO push_devices VALUES('first-device','a','one'),('second-device','a','two'),('other-device','b','other')");
 await revokeClientSessions(db,'a');
 assert.deepEqual(sql.prepare('SELECT digest FROM portal_sessions').all().map(r=>r.digest),['other']);
 assert.deepEqual(sql.prepare('SELECT endpoint FROM push_devices').all().map(r=>r.endpoint),['other-device']);
 sql.close();
});
