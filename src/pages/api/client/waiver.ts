import type {APIRoute} from 'astro';
import {getD1} from '../../../lib/db';
import {studioReady} from '../../../lib/studio-db';
import {privateHeaders} from '../../../lib/auth';
import {pilotEnabled,sessionCookie} from '../../../lib/portal-pilot';
import {sessionClient} from '../../../lib/portal-identity';
export const GET:APIRoute=async({url,cookies})=>{
 if(!pilotEnabled(url))return new Response(null,{status:404,headers:privateHeaders});
 await studioReady();const db=getD1();
 const client=await sessionClient(db,cookies.get(sessionCookie)?.value??'');
 if(!client)return new Response(null,{status:401,headers:privateHeaders});
 const row=await db.prepare("SELECT wording,version,signer,recorded_at FROM client_waivers WHERE client_id=? AND status='signed'").bind(client).first<{wording:string;version:string;signer:string;recorded_at:number}>();
 if(!row)return new Response(null,{status:404,headers:privateHeaders});
 return new Response(['La La Land Nail Hub',row.version,row.wording,'Signed by '+row.signer,new Date(row.recorded_at).toISOString()].join('\n\n'),{headers:{...privateHeaders,'Content-Type':'text/plain;charset=utf-8','Content-Disposition':'attachment; filename="signed-waiver.txt"'}});
};
