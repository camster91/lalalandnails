import {inspirationLimits,validateInspirationImage} from '../../../lib/booking-options';
import {bookRepairSlot} from '../../../lib/repair-slots';
import {fileRepair} from '../../../lib/repairs';
import type {APIRoute} from 'astro';
import {env} from 'cloudflare:workers';
import {getD1} from '../../../lib/db';
import {studioReady} from '../../../lib/studio-db';
import {privateHeaders,isSameOriginWrite} from '../../../lib/auth';
import {pilotEnabled,pilotWaiver,sessionCookie} from '../../../lib/portal-pilot';
import {issueChallenge,redeem,sessionClient,digest} from '../../../lib/portal-identity';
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
      const email=read('email').trim().toLowerCase(), address=request.headers.get('CF-Connecting-IP');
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
    if(action==='book-repair'){
      const saved=await bookRepairSlot(db,client,read('appointment'),read('day'));
      return saved?reply({ok:true}):reply({error:'That repair slot is unavailable. Refresh to see the latest times.'},409);
    }
    if(action==='repair'){
      const receivedAt=Date.now(), upload=input.get('photo');
      let photo:{bytes:ArrayBuffer;mime:string}|undefined;
      if(upload instanceof File && upload.size){
        if(upload.size>inspirationLimits.bytes)return reply({error:'Choose a JPEG or PNG under 300 KB.'},400);
        const bytes=await upload.arrayBuffer();
        try{validateInspirationImage(new Uint8Array(bytes),upload.type);}catch{return reply({error:'Choose a valid JPEG or PNG under 300 KB.'},400);}
        photo={bytes,mime:upload.type};
      }
      const saved=await fileRepair(db,client,read('appointment'),read('nails'),read('description'),receivedAt,photo);
      return saved?reply({ok:true}):reply({error:'Check the visit, warranty deadline and repair details.'},400);
    }
    if(action==='logout'){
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
