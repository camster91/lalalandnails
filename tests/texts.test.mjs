import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {initializeStudio} from '../src/lib/studio-schema.ts';
import {saveTimedRequest} from '../src/lib/booking-availability.ts';
import {resolveRequest} from '../src/lib/studio-requests.ts';
import {textSender,textBooked,textReminders,textEnv,textSettingsView,saveTextSettings,turnOffTexts,sendTestText} from '../src/lib/texts.ts';

async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);await initializeStudio(db);
 return {sql,db};
}
const created=Date.parse('2026-10-23T12:00:00Z');
async function booked(db,date='2026-10-26',time='10:00'){
 const id=(await saveTimedRequest(db,{name:'Fictional Client',phone:'+14165550123',contactMethod:'text',notes:'',leadSource:'direct',preferredDate:date,preferredTime:time,details:{selection:{serviceName:'Gel manicure',total:60,lines:[],shape:'Round'},links:[],images:[]}},created)).id;
 return (await resolveRequest(db,{leadId:id,outcome:'confirm',priceCents:null},'staff',created+1000)).id;
}

test('texts stay off until the SID, token and number all exist', ()=>{
 assert.equal(textSender({}),null);
 assert.equal(textSender({TWILIO_ACCOUNT_SID:'AC1',TWILIO_AUTH_TOKEN:'t'}),null);
 assert.equal(typeof textSender({TWILIO_ACCOUNT_SID:'AC1',TWILIO_AUTH_TOKEN:'t',TWILIO_FROM:'+15550000000'}),'function');
});

test('a text posts to Twilio with the right number and message', async()=>{
 const calls=[];
 const send=textSender({TWILIO_ACCOUNT_SID:'ACfake',TWILIO_AUTH_TOKEN:'fake',TWILIO_FROM:'+15550000000'},async(url,init)=>{calls.push({url,init});return new Response('{}',{status:201});});
 await send('+14165550123','Hello');
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.twilio.com/2010-04-01/Accounts/ACfake/Messages.json');
 assert.equal(calls[0].init.headers.authorization,'Basic '+btoa('ACfake:fake'));
 const body=new URLSearchParams(calls[0].init.body);
 assert.equal(body.get('To'),'+14165550123');assert.equal(body.get('From'),'+15550000000');assert.equal(body.get('Body'),'Hello');
 const failing=textSender({TWILIO_ACCOUNT_SID:'A',TWILIO_AUTH_TOKEN:'b',TWILIO_FROM:'c'},async()=>new Response('no',{status:400}));
 await assert.rejects(failing('+1','x'));
});

test('a confirmed booking texts the client once, with their page link', async()=>{
 const {sql,db}=await database();
 const id=await booked(db);
 const sent=[];const send=async(to,body)=>{sent.push({to,body});};
 assert.equal(await textBooked(db,send,id,async()=>'https://lalalandnails.ca/my/abc',created+2000),true);
 assert.equal(await textBooked(db,send,id,async()=>'https://lalalandnails.ca/my/abc',created+3000),false);
 assert.equal(sent.length,1);assert.equal(sent[0].to,'+14165550123');
 assert.match(sent[0].body,/^Hi Fictional, you're booked at La La Land Nails on Mon, Oct\.? 26 at 10:00/);
 assert.match(sent[0].body,/lalalandnails\.ca\/my\/abc/);
 sql.close();
});

test('a failed confirmation text can be tried again', async()=>{
 const {sql,db}=await database();
 const id=await booked(db);
 assert.equal(await textBooked(db,async()=>{throw Error('down');},id,async()=>'',created+2000),false);
 const sent=[];
 assert.equal(await textBooked(db,async(to,body)=>{sent.push(body);},id,async()=>'',created+3000),true);
 assert.equal(sent.length,1);
 sql.close();
});

test('the evening run reminds tomorrow\'s clients once and no one else', async()=>{
 const {sql,db}=await database();
 const tomorrow=await booked(db,'2026-10-27','11:00');
 const later=await booked(db,'2026-10-28','10:00');
 const evening=Date.parse('2026-10-26T23:00:00Z');
 const sent=[];const send=async(to,body)=>{sent.push(body);};
 assert.equal(await textReminders(db,send,evening),1);
 assert.equal(await textReminders(db,send,evening+60000),0);
 assert.equal(sent.length,1);
 assert.match(sent[0],/^Hi Fictional, see you tomorrow at 11:00/);
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_texts WHERE appointment_id=?").get(later).n,0);
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_texts WHERE appointment_id=?").get(tomorrow).n,1);
 sql.close();
});

test('a cancelled visit gets no reminder', async()=>{
 const {sql,db}=await database();
 const id=await booked(db,'2026-10-27','11:00');
 sql.prepare("UPDATE studio_appointments SET status='cancelled' WHERE id=?").run(id);
 const sent=[];
 assert.equal(await textReminders(db,async(to,body)=>{sent.push(body);},Date.parse('2026-10-26T23:00:00Z')),0);
 assert.equal(sent.length,0);
 sql.close();
});

const sid='AC'+'0123456789abcdef'.repeat(2), token='fedcba9876543210'.repeat(2);

test('staff save Twilio details in settings, and the token is never shown back', async()=>{
 const {sql,db}=await database();
 assert.deepEqual(await textEnv(db),{TWILIO_ACCOUNT_SID:undefined,TWILIO_AUTH_TOKEN:undefined,TWILIO_FROM:undefined,STUDIO_ALERT_PHONE:undefined});
 assert.equal((await textSettingsView(db)).on,false);
 await assert.rejects(saveTextSettings(db,{sid:'nope',token,from:'4165550100'},'staff'),/Account SID/);
 await assert.rejects(saveTextSettings(db,{sid,token:'short',from:'4165550100'},'staff'),/auth token/);
 await assert.rejects(saveTextSettings(db,{sid,token,from:'12'},'staff'),/phone number/);
 await saveTextSettings(db,{sid,token,from:'416 555 0100',alertPhone:'(416) 555-0111'},'staff');
 const view=await textSettingsView(db);
 assert.deepEqual(view,{on:true,sid:'AC…cdef',hasToken:true,from:'+14165550100',alertPhone:'+14165550111'});
 assert.ok(!JSON.stringify(view).includes(token));
 // Blank SID and token keep what was saved.
 await saveTextSettings(db,{sid:'',token:'',from:'4165550102',alertPhone:''},'staff');
 const env=await textEnv(db);
 assert.equal(env.TWILIO_ACCOUNT_SID,sid);assert.equal(env.TWILIO_AUTH_TOKEN,token);assert.equal(env.TWILIO_FROM,'+14165550102');assert.equal(env.STUDIO_ALERT_PHONE,undefined);
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_activity WHERE action='texts.save'").get().n,2);
 await turnOffTexts(db,'staff');
 assert.equal((await textSettingsView(db)).on,false);
 assert.equal(sql.prepare('SELECT count(*) n FROM studio_settings').get().n,0);
 sql.close();
});

test('a test text needs saved details and reports a Twilio failure plainly', async()=>{
 const {sql,db}=await database();
 await assert.rejects(sendTestText(db,'4165550111'),/Save your Twilio details first/);
 await saveTextSettings(db,{sid,token,from:'4165550100'},'staff');
 await assert.rejects(sendTestText(db,'12',async()=>new Response('{}',{status:201})),/mobile number/);
 const calls=[];
 await sendTestText(db,'416-555-0111',async(url,init)=>{calls.push(new URLSearchParams(init.body));return new Response('{}',{status:201});});
 assert.equal(calls[0].get('To'),'+14165550111');assert.equal(calls[0].get('From'),'+14165550100');
 await assert.rejects(sendTestText(db,'4165550111',async()=>new Response('{}',{status:401})),/Twilio didn't send it/);
 sql.close();
});

test('texts stay off if the settings table cannot be read', async()=>{
 const db={prepare:()=>{throw Error('no table');}};
 assert.deepEqual(await textEnv(db),{});
});
