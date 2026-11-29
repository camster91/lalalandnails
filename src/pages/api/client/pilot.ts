import {saveContact} from '../../../lib/communications';
import {sendText,supportedPush,testRecipient} from '../../../lib/studio-delivery';
import {joinList,confirmMemberVisit,moveMemberVisit} from '../../../lib/membership';
import {inspirationLimits,validateInspirationImage} from '../../../lib/booking-options';
import {bookRepairSlot} from '../../../lib/repair-slots';
import {fileRepair,appendRepairUpdate} from '../../../lib/repairs';
import type {APIRoute} from 'astro';
import {env} from 'cloudflare:workers';
import {getD1} from '../../../lib/db';
import {studioReady} from '../../../lib/studio-db';
import {privateHeaders,isSameOriginWrite} from '../../../lib/auth';
import {pilotEnabled,pilotWaiver,sessionCookie} from '../../../lib/portal-pilot';
import {issueChallenge,redeem,sessionClient,digest,revokeClientSessions} from '../../../lib/portal-identity';
import {clientWaiverStatus} from '../../../lib/client-waiver';
export const prerender=false;
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:privateHeaders});
export const POST:APIRoute=async ({request,url,cookies})=>{
  if(!pilotEnabled(url))return reply({},404);
  if(!isSameOriginWrite(request))return reply({},403);
  try {
    if(Number(request.headers.get('content-length'))>400000)return reply({error:'The attachment is too large.'},413);
    const input=await request.formData(), read=(k:string)=>String(input.get(k)??'');
    const action=read('action'), db=getD1(), secret=env.PORTAL_PILOT_SECRET!;
    await studioReady();
    if(action==='start'){
      let email=read('email').trim().toLowerCase();
      const address=request.headers.get('CF-Connecting-IP');
      if(read('method')==='sms'){
        const mobile=email.replace(/[ ()-]/g,'');
        if(!address||!/^\+1\d{10}$/.test(mobile)||!testRecipient(mobile))return reply({error:'Use your verified pilot mobile in +1 format.'},400);
        const owner=await db.prepare('SELECT i.email FROM client_contact c JOIN portal_identities i USING(client_id) WHERE c.mobile=?').bind(mobile).first<{email:string}>();
        if(!owner)return reply({id:crypto.randomUUID()});
        const challenge=await issueChallenge(db,owner.email,address,secret);
        if(!challenge)return reply({error:'Please try again in ten minutes.'},429);
        await sendText(mobile,'Your La La Land sign-in code is '+challenge.code,url.origin);return reply({id:challenge.id});
      }
      if(!['localhost','127.0.0.1'].includes(url.hostname)&&!testRecipient(email))return reply({error:'Use the designated pilot inbox.'},400);
      if(!address || !env.BOOKING_EMAIL)return reply({error:'Pilot email is unavailable.'},503);
      if(email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({error:'Enter a valid email address.'},400);
      const c=await issueChallenge(db,email,address,secret);
      if(!c)return reply({error:'Please wait ten minutes before requesting another code.'},429);
      const link=url.origin+'/client#'+new URLSearchParams({id:c.id,proof:c.link});
      await env.BOOKING_EMAIL.send({from:'requests@lalalandnails.ca',to:email,subject:'Your La La Land sign-in',text:'Your ten-minute code is '+c.code+'. Or open '+link+' and confirm sign-in.'});
      return reply({id:c.id});
    }
    if(action==='verify'){
      const session=await redeem(db,read('id'),read('proof'),secret,read('trusted')==='on');
      if(!session)return reply({error:'This code or link has expired or is incorrect.'},400);
      cookies.set(sessionCookie,session.token,{path:'/',httpOnly:true,secure:true,sameSite:'lax',maxAge:session.maxAge});
      return reply({ok:true});
    }
    const token=cookies.get(sessionCookie)?.value??'', client=await sessionClient(db,token);
    if(!client)return reply({error:'Sign in first.'},401);
    if(action==='mobile-start'){
      const mobile=read('mobile').replace(/[ ()-]/g,''),address=request.headers.get('CF-Connecting-IP');
      if(!address||!/^\+1\d{10}$/.test(mobile)||!testRecipient(mobile))return reply({error:'Enter an approved pilot mobile number.'},400);
      const c=await issueChallenge(db,'bind:'+client+':'+mobile,address,secret);
      if(!c)return reply({error:'Please try again in ten minutes.'},429);
      await sendText(mobile,'Your La La Land mobile verification code is '+c.code,url.origin);
      return reply({mobileChallenge:c.id});
    }
    if(action==='mobile-confirm'){
      const id=read('challenge'),key='bind:'+client+':'+read('mobile').replace(/[ ()-]/g,'');
      const proof=await digest(secret+id+read('code'));
      const r=await db.batch([
       db.prepare('UPDATE portal_challenges SET attempts=attempts+1 WHERE id=? AND email=? AND attempts<6').bind(id,key),
       db.prepare(`INSERT INTO client_contact(client_id,mobile,unsubscribe_key)
       SELECT ?,?,? FROM portal_challenges WHERE id=? AND email=? AND code_hash=? AND expires>? AND attempts<=5
       ON CONFLICT(client_id) DO UPDATE SET mobile=excluded.mobile,sms_marketing=0`).bind(client,key.slice(key.lastIndexOf(':')+1),crypto.randomUUID(),id,key,proof,Date.now()),
       db.prepare('DELETE FROM portal_challenges WHERE id=? AND email=? AND code_hash=?').bind(id,key,proof)]);
      return r[1].meta.changes?reply({ok:true}):reply({error:'Check the code and mobile number.'},400);
    }
    if(action==='preferences'){
      return await saveContact(db,client,read('channel'),read('emailOffers')==='on',read('smsOffers')==='on')?reply({ok:true}):reply({error:'Verify the mobile number or enable device notifications first.'},400);
    }
    if(action==='push-device'){
      const endpoint=read('endpoint');if(!supportedPush(endpoint))return reply({error:'Unsupported notification service.'},400);
      await db.prepare('INSERT INTO push_devices(endpoint,client_id,session_digest) VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET client_id=excluded.client_id,session_digest=excluded.session_digest').bind(endpoint,client,await digest(token)).run();
      return reply({ok:true});
    }
    if(action==='join-list'){await joinList(db,client,read('preferences'));return reply({ok:true});}
    if(action==='leave-list'){
      await db.prepare("DELETE FROM studio_memberships WHERE client_id=? AND state IN ('waiting','invited')").bind(client).run();
      return reply({ok:true});
    }
    if(action==='accept-invite'){
      const r=await db.prepare("UPDATE studio_memberships SET state='active' WHERE client_id=? AND state='invited' AND invite_until>?").bind(client,Date.now()).run();
      return r.meta.changes?reply({ok:true}):reply({error:'This invitation has expired.'},409);
    }
    if(action==='move-member-visit'){
      try{if(await moveMemberVisit(db,client,read('id'),read('day'),read('time')))return reply({ok:true});}catch{}
      return reply({error:'Choose an available weekday. For changes within 24 hours, contact Bianca.'},409);
    }
    if(action==='member-visit'){
      if(read('choice')==='skip'){
        const r=await db.prepare("INSERT INTO membership_skips SELECT p.client_id,p.day FROM membership_priority p JOIN studio_memberships m USING(client_id) WHERE p.client_id=? AND p.day=? AND m.state='active' AND NOT EXISTS(SELECT 1 FROM studio_appointments WHERE client_id=p.client_id AND local_date=p.day AND status='confirmed')").bind(client,read('day')).run();
        return r.meta.changes?reply({ok:true}):reply({error:'This date is no longer on hold.'},409);
      }
      if(await clientWaiverStatus(db,client)==='required')return reply({error:'Complete the first-visit waiver above.'},400);
      try{if(await confirmMemberVisit(db,client,read('day')))return reply({ok:true});}catch{}
      return reply({error:'This time is unavailable. Refresh your appointment list.'},409);
    }
    if(action==='book-repair'){
      const saved=await bookRepairSlot(db,client,read('appointment'),read('day'));
      return saved?reply({ok:true}):reply({error:'That repair slot is unavailable. Refresh to see the latest times.'},409);
    }
    if(action==='repair'||action==='repair-update'){
      const receivedAt=Date.now(), upload=input.get('photo');
      let photo:{bytes:ArrayBuffer;mime:string}|undefined;
      if(upload instanceof File && upload.size){
        if(upload.size>inspirationLimits.bytes)return reply({error:'Choose a JPEG or PNG under 300 KB.'},400);
        const bytes=await upload.arrayBuffer();
        try{validateInspirationImage(new Uint8Array(bytes),upload.type);}catch{return reply({error:'Choose a valid JPEG or PNG under 300 KB.'},400);}
        photo={bytes,mime:upload.type};
      }
      const saved=action==='repair-update'?await appendRepairUpdate(db,client,read('appointment'),read('updateId'),read('description'),photo):await fileRepair(db,client,read('appointment'),read('nails'),read('description'),receivedAt,photo);
      return saved?reply({ok:true}):reply({error:'Check the visit, warranty deadline and repair details.'},400);
    }
    if(action==='logout'||action==='logout-all'){
      if(action==='logout-all')await revokeClientSessions(db,client);
      else
      await db.prepare('DELETE FROM portal_sessions WHERE digest=?').bind(await digest(token)).run();
      cookies.delete(sessionCookie,{path:'/',secure:true});return reply({ok:true});
    }
    if(action==='sign'){
      const name=read('name').trim();
      if(name.length<2 || name.length>100 || read('agree')!=='on' || read('version')!==pilotWaiver.version)return reply({error:'Review the wording, enter your name and confirm.'},400);
      if(await clientWaiverStatus(db,client)==='required'){
        await db.prepare("INSERT INTO client_waivers(client_id,status,recorded_at,recorded_by,version,wording,signer) VALUES(?,'signed',?,?,?,?,?) ON CONFLICT(client_id) DO NOTHING").bind(client,Date.now(),client,pilotWaiver.version,pilotWaiver.wording,name).run();
      }
      return reply({ok:true});
    }
    return reply({},400);
  } catch {return reply({error:'The request could not be completed. Please try again.'},503);}
};
