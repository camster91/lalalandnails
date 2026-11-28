import type {APIRoute} from 'astro';
import {env} from 'cloudflare:workers';
import {getD1} from '../../lib/db';
import {studioReady} from '../../lib/studio-db';
import {handleBookingRequest} from '../../lib/booking-request';
import {pilotEnabled,sessionCookie} from '../../lib/portal-pilot';
import {sessionClient} from '../../lib/portal-identity';
import {clientWaiverStatus} from '../../lib/client-waiver';
export const POST:APIRoute=async ({request,url,cookies})=>{
 let portalClient:string|undefined;
 if(pilotEnabled(url)){
   await studioReady();
   portalClient=await sessionClient(getD1(),cookies.get(sessionCookie)?.value??'')??undefined;
   if(!portalClient || await clientWaiverStatus(getD1(),portalClient)==='required')
     return Response.json({ok:false,message:'Open the client portal to sign in and complete your first-visit waiver. Keep this booking open while you sign in.'},{status:403,headers:{'Cache-Control':'no-store'}});
 }
 return handleBookingRequest(request,{portalClient,
 db:getD1(),ready:studioReady,allowDraft:import.meta.env.DEV,
 send:async message=>{if(portalClient)return; if(!env.BOOKING_EMAIL)throw Error('Email binding unavailable');await env.BOOKING_EMAIL.send(message);},
});
};
