import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../src/lib/db-schema.ts';
import {studioSchema} from '../src/lib/studio-schema.ts';
import {capacitySchema, saveTimedRequest} from '../src/lib/booking-availability.ts';
import {resolveRequest} from '../src/lib/studio-requests.ts';
import {createClientLink, portalView, saveClientForm} from '../src/lib/client-portal.ts';
import {parseStudioCommand} from '../src/lib/studio-validation.ts';
import {saveStudioCommand} from '../src/lib/studio-store.ts';
import {buildRobots} from '../src/lib/seo.ts';
import {siteConfig} from '../src/data/site.ts';

const created=Date.parse('2026-10-23T12:00:00Z');
async function database(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 const prepare=(s,p=[])=>({bind:(...v)=>prepare(s,v),all:async()=>({results:sql.prepare(s).all(...p)}),first:async()=>sql.prepare(s).get(...p)||null,run:async()=>({meta:sql.prepare(s).run(...p)})});
 const db={prepare,batch:async stmts=>{sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await initializeDatabase(db);for(const s of studioSchema)sql.exec(s);for(const s of capacitySchema)sql.exec(s);
 return {sql,db};
}
async function bookedClient(db){
 const lead=(await saveTimedRequest(db,{name:'Fictional Client',phone:'+14165550123',contactMethod:'text',notes:'',leadSource:'direct',preferredDate:'2026-10-26',preferredTime:'10:00',details:{selection:{serviceName:'Gel manicure',total:60,lines:[],shape:''},links:[],images:[]}},created)).id;
 return resolveRequest(db,{leadId:lead,outcome:'confirm',priceCents:null},'staff',created+1000);
}
const form=(o)=>{const f=new FormData();for(const [k,v] of Object.entries(o))f.set(k,v);return f;};

test('confirm returns the client so a link can be made, and the link shows the visit', async()=>{
 const {sql,db}=await database();
 const r=await bookedClient(db);
 assert.ok(r.clientId);
 const {token}=await createClientLink(db,r.clientId,'staff',created+2000);
 assert.match(token,/^[a-f0-9]{64}$/);
 assert.equal(sql.prepare('SELECT count(*) n FROM studio_client_links WHERE token_hash=?').get(token).n,0,'only a digest is stored');
 const v=await portalView(db,token,created+3000);
 assert.equal(v.firstName,'Fictional');assert.equal(v.upcoming.length,1);assert.equal(v.upcoming[0].price_cents,6000);
 assert.equal(v.formDone,false);
 assert.equal(Object.keys(v.upcoming[0]).includes('notes'),false,'private notes stay out');
 sql.close();
});

test('a new link replaces the old one; bad, expired and archived links show nothing', async()=>{
 const {sql,db}=await database();
 const r=await bookedClient(db);
 const first=(await createClientLink(db,r.clientId,'staff',created)).token;
 const second=(await createClientLink(db,r.clientId,'staff',created+1)).token;
 assert.equal(await portalView(db,first,created+2),null);
 assert.ok(await portalView(db,second,created+2));
 assert.equal(await portalView(db,'nope',created),null);
 assert.equal(await portalView(db,second,created+366*86400000),null);
 sql.prepare('UPDATE studio_clients SET archived_at=1').run();
 assert.equal(await portalView(db,second,created+2),null);
 await assert.rejects(createClientLink(db,r.clientId,'staff'),/Client not found/);
 sql.close();
});

test('the client form saves answers, sets and withdraws consent, and keeps earlier notes', async()=>{
 const {sql,db}=await database();
 const r=await bookedClient(db);
 sql.prepare("UPDATE studio_clients SET sensitivities='Bianca noted: acetone dries skin'").run();
 const {token}=await createClientLink(db,r.clientId,'staff',created);
 await assert.rejects(saveClientForm(db,token,form({sensitivities:'latex'}),created+1),/tick the box/);
 await saveClientForm(db,token,form({sensitivities:'Latex',health:'Healing cut on left thumb',policy:'yes',photo:'yes',marketing:'yes'}),created+2);
 let c=sql.prepare('SELECT * FROM studio_clients').get();
 assert.match(c.sensitivities,/acetone/);assert.match(c.sensitivities,/Latex/);
 assert.equal(c.photo_consent_at,created+2);assert.equal(c.marketing_consent_at,created+2);
 const v=await portalView(db,token,created+3);
 assert.equal(v.formDone,true);assert.equal(v.answers.health,'Healing cut on left thumb');assert.equal(v.marketingConsent,true);
 await saveClientForm(db,token,form({sensitivities:'Latex',policy:'yes',photo:'yes'}),created+4);
 c=sql.prepare('SELECT * FROM studio_clients').get();
 assert.equal(c.marketing_consent_at,null,'unticking withdraws marketing consent');
 assert.equal(c.photo_consent_at,created+2,'keeps the first consent time');
 assert.equal((c.sensitivities.match(/Latex/g)||[]).length,1,'same answer is not added twice');
 await assert.rejects(saveClientForm(db,'0'.repeat(64),form({policy:'yes'}),created),/expired/);
 await assert.rejects(saveClientForm(db,token,form({policy:'yes',health:'x'.repeat(501)}),created+5),/under 500/);
 assert.equal(sql.prepare("SELECT count(*) n FROM studio_activity WHERE actor='client'").get().n,2);
 sql.close();
});

test('the studio command makes links and robots keep client pages out of search', async()=>{
 const {sql,db}=await database();
 const r=await bookedClient(db);
 const out=await saveStudioCommand(parseStudioCommand({action:'client.link',clientId:r.clientId}),db,'staff');
 assert.match(out.token,/^[a-f0-9]{64}$/);
 assert.throws(()=>parseStudioCommand({action:'client.link',clientId:'x'}));
 assert.match(buildRobots(siteConfig,new URL('https://lalalandnails.ca/robots.txt')),/Disallow: \/my\//);
 sql.close();
});
