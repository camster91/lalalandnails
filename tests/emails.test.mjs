import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {initializeStudio} from '../src/lib/studio-schema.ts';
import {saveTimedRequest} from '../src/lib/booking-availability.ts';
import {resolveRequest} from '../src/lib/studio-requests.ts';
import {cleanEmail,emailSettings,saveEmailSettings,mailer,sendTestEmail,emailVisit,emailReminders} from '../src/lib/emails.ts';
import {createClientLink,portalView,saveClientAsk,markAskDone,openAsks,signInLink,allowSignIn} from '../src/lib/client-portal.ts';

async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);await initializeStudio(db);
 return {sql,db};
}
const created=Date.parse('2026-10-23T12:00:00Z');
async function booked(db,{date='2026-10-26',time='10:00',email='fictional@example.com',phone='+14165550123'}={}){
 const id=(await saveTimedRequest(db,{name:'Fictional Client',phone,email,contactMethod:'text',notes:'',leadSource:'direct',preferredDate:date,preferredTime:time,details:{selection:{serviceName:'Gel manicure',total:60,lines:[],shape:'Round'},links:[],images:[]}},created)).id;
 return (await resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',created+1000)).id;
}
const outbox=()=>{const sent=[];return {sent,send:async m=>{sent.push(m);}};};
const form=o=>{const f=new FormData();for(const [k,v] of Object.entries(o))f.set(k,v);return f;};

test('email addresses are tidied, and bad ones are refused', ()=>{
 assert.equal(cleanEmail(' Bianca@Example.COM '),'bianca@example.com');
 assert.equal(cleanEmail(''),'');
 assert.equal(cleanEmail('not an email'),null);
 assert.equal(cleanEmail('a@b'),null);
});

test('emails stay off until staff turn them on with a reply-to address', async()=>{
 const {sql,db}=await database();
 assert.deepEqual(await emailSettings(db),{on:false,replyTo:''});
 assert.equal(mailer(await emailSettings(db),{send:async()=>{}}),null);
 await assert.rejects(saveEmailSettings(db,{on:true,replyTo:''},'staff'),/replies/);
 await saveEmailSettings(db,{on:true,replyTo:'Bianca@Example.com'},'staff');
 assert.deepEqual(await emailSettings(db),{on:true,replyTo:'bianca@example.com'});
 assert.equal(mailer(await emailSettings(db),undefined),null);
 const calls=[];const send=mailer(await emailSettings(db),{send:async m=>{calls.push(m);}});
 await send({from:{email:'bookings@lalalandnails.ca',name:'x'},to:'c@example.com',subject:'s',text:'t',html:'h'});
 assert.equal(calls[0].replyTo,'bianca@example.com');
 await saveEmailSettings(db,{on:false,replyTo:'bianca@example.com'},'staff');
 assert.equal((await emailSettings(db)).on,false);
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_activity WHERE action LIKE 'emails.%'").get().n,2);
 sql.close();
});

test('a test email needs emails on and explains a failed send plainly', async()=>{
 await assert.rejects(sendTestEmail(null,'a@example.com'),/Turn on emails/);
 const {sent,send}=outbox();
 await sendTestEmail(send,'a@example.com');assert.equal(sent[0].to,'a@example.com');
 await assert.rejects(sendTestEmail(async()=>{throw Error('no');},'a@example.com'),/may not be set up/);
});

test('a confirmed booking emails the client once, with their page link', async()=>{
 const {sql,db}=await database();
 const id=await booked(db);const {sent,send}=outbox();
 assert.equal(await emailVisit(db,send,id,'booked','https://lalalandnails.ca/my/abc',created+2000),true);
 assert.equal(await emailVisit(db,send,id,'booked','https://lalalandnails.ca/my/abc',created+3000),false);
 assert.equal(sent.length,1);assert.equal(sent[0].to,'fictional@example.com');
 assert.match(sent[0].subject,/booked/i);assert.match(sent[0].html,/lalalandnails\.ca\/my\/abc/);
 assert.match(sent[0].text,/Hi Fictional/);
 sql.close();
});

test('no email goes to a client without an address', async()=>{
 const {sql,db}=await database();
 const id=await booked(db,{email:null});const {sent,send}=outbox();
 assert.equal(await emailVisit(db,send,id,'booked','',created+2000),false);
 assert.equal(sent.length,0);sql.close();
});

test('a failed email can be tried again', async()=>{
 const {sql,db}=await database();const id=await booked(db);
 assert.equal(await emailVisit(db,async()=>{throw Error('down');},id,'booked','',created+2000),false);
 const {sent,send}=outbox();
 assert.equal(await emailVisit(db,send,id,'booked','',created+3000),true);assert.equal(sent.length,1);sql.close();
});

test('a moved visit emails once per new time, and a cancelled visit emails once', async()=>{
 const {sql,db}=await database();const id=await booked(db);const {sent,send}=outbox();
 sql.prepare('UPDATE studio_appointments SET start_at=start_at+3600000 WHERE id=?').run(id);
 assert.equal(await emailVisit(db,send,id,'changed','',created+2000),true);
 assert.equal(await emailVisit(db,send,id,'changed','',created+3000),false);
 assert.equal(await emailVisit(db,send,id,'cancelled','',created+3000),false,'not cancelled yet');
 sql.prepare("UPDATE studio_appointments SET status='cancelled' WHERE id=?").run(id);
 assert.equal(await emailVisit(db,send,id,'cancelled','',created+4000),true);
 assert.equal(await emailVisit(db,send,id,'cancelled','',created+5000),false);
 assert.equal(sent.length,2);assert.match(sent[0].subject,/moved|changed/i);assert.match(sent[1].subject,/cancel/i);
 sql.close();
});

test('the evening run emails tomorrow\'s clients once and no one else', async()=>{
 const {sql,db}=await database();
 const tomorrow=await booked(db,{date:'2026-10-27'});
 await booked(db,{date:'2026-10-28',phone:'+14165550124',email:'other@example.com'});
 const {sent,send}=outbox();const evening=Date.parse('2026-10-26T23:00:00Z');
 assert.equal(await emailReminders(db,send,evening),1);
 assert.equal(await emailReminders(db,send,evening+60000),0);
 assert.equal(sent.length,1);assert.equal(sent[0].to,'fictional@example.com');assert.match(sent[0].subject,/tomorrow/i);
 sql.close();
});

test('a client can ask to change or cancel a visit, once, and Bianca can mark it done', async()=>{
 const {sql,db}=await database();const id=await booked(db);
 const client=sql.prepare('SELECT client_id FROM studio_appointments WHERE id=?').get(id).client_id;
 const {token}=await createClientLink(db,client,'staff',created+2000);
 await assert.rejects(saveClientAsk(db,token,form({visit:id,kind:'move'}),created+3000),/change or cancel/);
 const ask=await saveClientAsk(db,token,form({visit:id,kind:'change',note:'Can we do 1pm?'}),created+3000);
 assert.equal(ask.kind,'change');assert.equal(ask.name,'Fictional Client');
 await assert.rejects(saveClientAsk(db,token,form({visit:id,kind:'cancel'}),created+4000),/already asked/);
 const view=await portalView(db,token,created+5000);assert.equal(view.upcoming[0].asked,'change');
 assert.equal(sql.prepare('SELECT status FROM studio_appointments WHERE id=?').get(id).status,'confirmed','nothing changes by itself');
 const open=await openAsks(db);assert.equal(open.length,1);assert.equal(open[0].note,'Can we do 1pm?');
 await markAskDone(db,ask.id,'staff',created+6000);
 await assert.rejects(markAskDone(db,ask.id,'staff',created+7000),/already handled/);
 assert.equal((await openAsks(db)).length,0);
 await assert.rejects(saveClientAsk(db,'0'.repeat(64),form({visit:id,kind:'cancel'}),created+8000),/expired/);
 sql.close();
});

test('a client cannot ask about someone else\'s visit or a past one', async()=>{
 const {sql,db}=await database();const mine=await booked(db);
 const theirs=await booked(db,{date:'2026-10-27',phone:'+14165550124',email:'other@example.com'});
 const client=sql.prepare('SELECT client_id FROM studio_appointments WHERE id=?').get(mine).client_id;
 const {token}=await createClientLink(db,client,'staff',created+2000);
 await assert.rejects(saveClientAsk(db,token,form({visit:theirs,kind:'cancel'}),created+3000),/no longer be changed/);
 await assert.rejects(saveClientAsk(db,token,form({visit:mine,kind:'cancel'}),Date.parse('2026-10-27T12:00:00Z')),/no longer be changed/);
 sql.close();
});

test('email sign-in makes a 7-day link only for a known client, and keeps their other links', async()=>{
 const {sql,db}=await database();const id=await booked(db);
 const client=sql.prepare('SELECT client_id FROM studio_appointments WHERE id=?').get(id).client_id;
 const {token:old}=await createClientLink(db,client,'staff',created+2000);
 assert.equal(await signInLink(db,'nobody@example.com',created+3000),null);
 const link=await signInLink(db,'fictional@example.com',created+3000);
 assert.equal(link.name,'Fictional Client');
 assert.ok(await portalView(db,link.token,created+4000));
 assert.ok(await portalView(db,old,created+4000),'the link Bianca sent still works');
 assert.equal(await portalView(db,link.token,created+8*86400000),null,'expires after a week');
 assert.ok(await signInLink(db,'fictional@example.com',created+3001));
 assert.ok(await signInLink(db,'fictional@example.com',created+3002));
 assert.equal(await signInLink(db,'fictional@example.com',created+3003),null,'3 an hour at most');
 sql.close();
});

test('sign-in emails are limited per network', async()=>{
 const {sql,db}=await database();
 for(let i=0;i<10;i++)assert.equal(await allowSignIn(db,'192.0.2.1',created),true);
 assert.equal(await allowSignIn(db,'192.0.2.1',created),false);
 assert.equal(await allowSignIn(db,'192.0.2.2',created),true);
 sql.close();
});

test('a booking form email is never added to an existing client found by phone', async()=>{
 const {sql,db}=await database();
 const first=await booked(db,{email:null});
 const client=sql.prepare('SELECT client_id FROM studio_appointments WHERE id=?').get(first).client_id;
 await booked(db,{date:'2026-10-27',email:'someone-else@example.com'});
 assert.equal(sql.prepare('SELECT email FROM studio_clients WHERE id=?').get(client).email,null);
 sql.close();
});

test('client page posts are accepted only from this site', async()=>{
 const {sameOrigin}=await import('../src/lib/same-origin.ts');
 const post=h=>new Request('https://lalalandnails.ca/my',{method:'POST',headers:h});
 assert.equal(sameOrigin(post({origin:'https://lalalandnails.ca'}),'https://lalalandnails.ca'),true);
 assert.equal(sameOrigin(post({origin:'https://evil.example'}),'https://lalalandnails.ca'),false);
 assert.equal(sameOrigin(post({origin:'null','sec-fetch-site':'same-origin'}),'https://lalalandnails.ca'),true);
 assert.equal(sameOrigin(post({origin:'null','sec-fetch-site':'cross-site'}),'https://lalalandnails.ca'),false);
 assert.equal(sameOrigin(post({}),'https://lalalandnails.ca'),false);
});
