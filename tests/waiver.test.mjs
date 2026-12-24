import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {studioSchema} from '../src/lib/studio-schema.ts';
import {capacitySchema, saveTimedRequest} from '../src/lib/booking-availability.ts';
import {resolveRequest} from '../src/lib/studio-requests.ts';
import {createClientLink, portalView} from '../src/lib/client-portal.ts';
import {saveWaiver, waiverCurrent, waiverText, waiver, WAIVER_VERSION} from '../src/lib/waiver.ts';

const created=Date.parse('2027-01-02T15:00:00Z');
const DAY=86400000;
async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);for(const s of studioSchema)sql.exec(s);for(const s of capacitySchema)sql.exec(s);
 return {sql,db};
}
async function linkedClient(db){
 const lead=(await saveTimedRequest(db,{name:'Fictional Client',phone:'+14165550123',contactMethod:'text',notes:'',leadSource:'direct',preferredDate:'2027-01-05',preferredTime:'10:00',details:{selection:{serviceName:'Gel manicure',total:60,lines:[],shape:''},links:[],images:[]}},created)).id;
 const r=await resolveRequest(db,{leadId:lead,outcome:'confirm',priceCents:null},'staff',created+1000);
 return (await createClientLink(db,r.clientId,'staff',created+2000)).token;
}
const form=(o)=>{const f=new FormData();for(const [k,v] of Object.entries(o))f.set(k,v);return f;};

test('the waiver names the studio and has no template placeholders', ()=>{
 const text=waiverText();
 assert.match(text,/La La Land Nail Hub/);
 assert.doesNotMatch(text,/Your Business Name|Your Logo|pedicure|callus/i);
 assert.match(text,new RegExp(waiver.agree.replace(/[.()]/g,'\\$&')));
});

test('a client signs on their page, and the signed copy is kept with the exact text', async()=>{
 const {sql,db}=await database();
 const token=await linkedClient(db);
 let v=await portalView(db,token,created+3000);
 assert.equal(v.waiver.current,false);assert.equal(v.waiver.signedAt,null);
 await assert.rejects(saveWaiver(db,token,form({signature:'Fictional Client'}),created+4000),/tick the box/);
 await assert.rejects(saveWaiver(db,token,form({agree:'yes',signature:' '}),created+4000),/full name/);
 await assert.rejects(saveWaiver(db,'0'.repeat(64),form({agree:'yes',signature:'Fictional Client'}),created+4000),/expired/);
 await saveWaiver(db,token,form({agree:'yes',signature:'  Fictional   Client '}),created+5000);
 const row=sql.prepare('SELECT * FROM studio_client_waivers').get();
 assert.equal(row.signed_name,'Fictional Client');assert.equal(row.version,WAIVER_VERSION);assert.equal(row.waiver_text,waiverText());
 v=await portalView(db,token,created+6000);
 assert.equal(v.waiver.current,true);assert.equal(v.waiver.signedName,'Fictional Client');
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_activity WHERE action='client.waiver'").get().n,1);
 sql.close();
});

test('a signature runs out at the new year or after six months', ()=>{
 const jan=Date.parse('2027-01-10T15:00:00Z');
 assert.equal(waiverCurrent(jan,null,WAIVER_VERSION,jan+30*DAY),true);
 assert.equal(waiverCurrent(jan,null,WAIVER_VERSION,jan+190*DAY),false,'six months with no visit');
 assert.equal(waiverCurrent(jan,jan+150*DAY,WAIVER_VERSION,jan+190*DAY),true,'a recent visit keeps it going');
 assert.equal(waiverCurrent(Date.parse('2027-12-30T15:00:00Z'),null,WAIVER_VERSION,Date.parse('2028-01-02T15:00:00Z')),false,'new year');
 assert.equal(waiverCurrent(jan,null,'old',jan+DAY),false,'new wording needs a new signature');
 assert.equal(waiverCurrent(null,null,null,jan),false);
});

test('signing is limited to a few tries a day', async()=>{
 const {sql,db}=await database();
 const token=await linkedClient(db);
 for(let i=0;i<5;i++)await saveWaiver(db,token,form({agree:'yes',signature:'Fictional Client'}),created+5000+i);
 await assert.rejects(saveWaiver(db,token,form({agree:'yes',signature:'Fictional Client'}),created+6000),/Too many/);
 sql.close();
});
