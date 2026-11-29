import {env} from 'cloudflare:workers';
import {SignJWT,importJWK} from 'jose';
export function testRecipient(address:string){return (env.PORTAL_TEST_RECIPIENTS??'').split(',').map(s=>s.trim().toLowerCase()).includes(address.toLowerCase());}
export function supportedPush(value:string){
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&['fcm.googleapis.com','updates.push.services.mozilla.com','push.services.mozilla.com','web.push.apple.com'].includes(u.hostname);}catch{return false;}
}
export async function sendText(to:string,body:string,origin:string){
 if(!testRecipient(to)||!env.TWILIO_ACCOUNT_SID||!env.TWILIO_AUTH_TOKEN||!env.TWILIO_FROM)throw Error('SMS setup required');
 const res=await fetch('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(env.TWILIO_ACCOUNT_SID)+'/Messages.json',{
 method:'POST',headers:{Authorization:'Basic '+btoa(env.TWILIO_ACCOUNT_SID+':'+env.TWILIO_AUTH_TOKEN)},body:new URLSearchParams({To:to,From:env.TWILIO_FROM,Body:body,StatusCallback:origin+'/api/client/sms-hook'})});
 if(!res.ok)throw Error('SMS provider rejected request');return (await res.json() as {sid:string}).sid;
}
export async function deliverNext(db:D1Database,origin:string){
 // Dispatch is deliberately single-message and staff-initiated for the pilot.
 const msg=await db.prepare(`UPDATE client_messages SET status='sending',attempts=attempts+1 WHERE id=(
 SELECT id FROM client_messages WHERE status='queued' AND due<=? ORDER BY id LIMIT 1) RETURNING *`).bind(Date.now()).first<{id:number;client_id:string;subject:string;body:string;channel:string;campaign:string|null}>();
 if(!msg)return 'Queue clear';
 let status='failed',providerId:string|null=null;
 try{
 const c=await db.prepare(`SELECT i.email,c.* FROM portal_identities i LEFT JOIN client_contact c USING(client_id) WHERE i.client_id=?`).bind(msg.client_id).first<{email:string;mobile:string|null;channel:string|null;email_marketing:number;sms_marketing:number;unsubscribe_key:string}>();
 if(!c)throw Error();
 const channel=msg.channel==='preferred'?(c.channel||'email'):msg.channel;
 const campaign=msg.campaign?await db.prepare('SELECT state FROM campaign_drafts WHERE id=?').bind(msg.campaign).first<{state:string}>():null;
 if(msg.campaign && (campaign?.state!=='scheduled'||!(channel==='email'?c.email_marketing:c.sms_marketing)))status='suppressed';
 else{
 const recipient=channel==='sms'?c.mobile:c.email;
 if(!recipient||!testRecipient(recipient))throw Error();
 const footer=msg.campaign?'\nLa La Land Nail Hub · '+(env.STUDIO_SENDER_ADDRESS||'')+'\nBook a visit: '+origin+'/client?campaign='+encodeURIComponent(msg.campaign)+'\nUnsubscribe: '+origin+'/unsubscribe?key='+encodeURIComponent(c.unsubscribe_key)+'&channel='+channel:'\n'+origin+'/client';
 if(msg.campaign&&!env.STUDIO_SENDER_ADDRESS)throw Error();
 if(channel==='sms')providerId=await sendText(recipient,msg.body+footer,origin);
 else if(channel==='email'){
 const inactive=await db.prepare('SELECT 1 FROM studio_email_bounces WHERE recipient=? AND inactive=1 LIMIT 1').bind(recipient.toLowerCase()).first();
 if(inactive){await db.prepare("UPDATE client_messages SET status='suppressed' WHERE id=? AND status='sending'").bind(msg.id).run();return 'suppressed';}
 if(env.POSTMARK_SERVER_TOKEN){
   if(!env.STUDIO_REPLY_TO || (msg.campaign && !env.POSTMARK_BROADCAST_STREAM))throw Error('Email stream setup required');
   const sent=await fetch('https://api.postmarkapp.com/email',{method:'POST',headers:{'Content-Type':'application/json','X-Postmark-Server-Token':env.POSTMARK_SERVER_TOKEN},body:JSON.stringify({
     From:'requests@lalalandnails.ca',To:recipient,ReplyTo:env.STUDIO_REPLY_TO,Subject:msg.subject,TextBody:msg.body+footer,
     MessageStream:msg.campaign?env.POSTMARK_BROADCAST_STREAM:'outbound',Metadata:{studio_message_id:String(msg.id)}
   })});
   if(!sent.ok)throw Error('Email rejected');
   providerId=(await sent.json() as {MessageID:string}).MessageID;
 }else{
 if(!env.BOOKING_EMAIL)throw Error();
 await env.BOOKING_EMAIL.send({from:'requests@lalalandnails.ca',to:recipient,subject:msg.subject,text:msg.body+footer});
 }
 }else{
 if(!env.VAPID_PRIVATE_JWK||!env.VAPID_PUBLIC_KEY)throw Error();
 const devices=(await db.prepare('SELECT endpoint FROM push_devices d JOIN portal_sessions s ON d.session_digest=s.digest WHERE d.client_id=? AND s.expires>?').bind(msg.client_id,Date.now()).all<{endpoint:string}>()).results;
 const key=await importJWK(JSON.parse(env.VAPID_PRIVATE_JWK),'ES256');let accepted=0;
 for(const {endpoint} of devices){if(!supportedPush(endpoint))continue;
 const jwt=await new SignJWT({sub:'mailto:requests@lalalandnails.ca'}).setProtectedHeader({alg:'ES256'}).setAudience(new URL(endpoint).origin).setExpirationTime('6h').sign(key);
 const r=await fetch(endpoint,{method:'POST',redirect:'error',headers:{TTL:'3600',Authorization:'vapid t='+jwt+', k='+env.VAPID_PUBLIC_KEY}});
 if(r.ok)accepted++;else if([404,410].includes(r.status))await db.prepare('DELETE FROM push_devices WHERE endpoint=?').bind(endpoint).run();}
 if(!accepted)throw Error();
 }
 status='accepted';}
 }catch{status='failed';}
 await db.prepare('UPDATE client_messages SET status=?,provider_id=? WHERE id=? AND status=\'sending\'').bind(status,providerId,msg.id).run();
 return status;
}
