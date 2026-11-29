import type {APIRoute} from 'astro';
import {env} from 'cloudflare:workers';
import {studioReady} from '../../../lib/studio-db';
import {getD1} from '../../../lib/db';
import {pilotEnabled} from '../../../lib/portal-pilot';
export const POST:APIRoute=async({request,url})=>{
 if(!pilotEnabled(url)||!env.TWILIO_AUTH_TOKEN)return new Response(null,{status:404});
 const params=await request.formData(),enc=new TextEncoder();
 const signed=url.href+[...new Set(params.keys())].sort().map(k=>k+params.get(k)).join('');
 const key=await crypto.subtle.importKey('raw',enc.encode(env.TWILIO_AUTH_TOKEN),{name:'HMAC',hash:'SHA-1'},false,['verify']);
 let valid=false;try{valid=await crypto.subtle.verify('HMAC',key,Uint8Array.from(atob(request.headers.get('X-Twilio-Signature')||''),c=>c.charCodeAt(0)),enc.encode(signed));}catch{}
 if(!valid)return new Response(null,{status:403});
 await studioReady();const db=getD1(),get=(k:string)=>String(params.get(k)??'');
 if(get('Body') && get('To')===env.TWILIO_FROM){
 const from=get('From'),body=get('Body').slice(0,1600);
 const ops=[db.prepare("INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body,channel,direction,status) SELECT ?,client_id,'SMS reply',?,'sms','in','received' FROM client_contact WHERE mobile=?").bind('in:'+get('MessageSid'),body,from)];
 if(/^(stop|stopall|unsubscribe|cancel|end|quit)$/i.test(body.trim()))ops.push(db.prepare("UPDATE client_contact SET sms_marketing=0,channel=CASE WHEN channel='sms' THEN 'email' ELSE channel END WHERE mobile=?").bind(from));
 await db.batch(ops);
 }else if(['delivered','failed','undelivered'].includes(get('MessageStatus'))){
 await db.prepare("UPDATE client_messages SET status=? WHERE provider_id=? AND status IN ('sending','accepted')").bind(get('MessageStatus'),get('MessageSid')).run();
 }
 return new Response('<Response/>',{headers:{'Content-Type':'text/xml'}});
};
