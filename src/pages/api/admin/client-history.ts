import {pilotEnabled} from '../../../lib/portal-pilot';
import {enrolReturningClient} from '../../../lib/portal-enrolment';
import { clientWaiverStatus } from '../../../lib/client-waiver';
import type { APIRoute } from "astro";
import { getStaffAccess, privateHeaders, isSameOriginWrite } from "../../../lib/auth";
import { getD1 } from "../../../lib/db";
import { studioReady } from "./studio";
import { uuid, StudioError } from "../../../lib/studio-validation";
export const prerender = false;
export const GET: APIRoute = async ({ request, url }) => {
  const json = (v: unknown, status = 200) =>
    Response.json(v, { status, headers: privateHeaders });
  const access = await getStaffAccess(request);
  if (!access.user)
    return json(
      { error: "Staff sign-in required." },
      access.configured ? 401 : 503,
    );
  try {
    const id = uuid(url.searchParams.get("id"));
    await studioReady();
    const appointments = await getD1()
      .prepare(
        "SELECT id,start_at,end_at,service_name,status,price_cents,notes FROM studio_appointments WHERE client_id=? ORDER BY start_at DESC LIMIT 100",
      )
      .bind(id)
      .all();
    return json({ appointments: appointments.results, limit: 100, pilot: pilotEnabled(url), linked: !!(await getD1().prepare('SELECT 1 FROM portal_identities WHERE client_id=?').bind(id).first()), waiverStatus: await clientWaiverStatus(getD1(), id) });
  } catch (error) {
    return json(
      {
        error:
          error instanceof StudioError
            ? error.message
            : "History is temporarily unavailable.",
      },
      error instanceof StudioError ? 400 : 503,
    );
  }
};

export const POST: APIRoute = async ({request,url})=>{
  const reply=(data:unknown,status:number)=>Response.json(data,{status,headers:privateHeaders});
  if(!pilotEnabled(url))return reply({},404);
  if(!isSameOriginWrite(request))return reply({},403);
  const access=await getStaffAccess(request);
  if(!access.user)return reply({},401);
  try{
    const data=await request.json() as {id?:string;email?:string;confirmed?:boolean};
    if(data.confirmed!==true || typeof data.email!=='string')return reply({error:'Confirm the returning client and their email.'},400);
    await studioReady();
    await enrolReturningClient(getD1(),uuid(data.id),data.email.trim().toLowerCase(),access.user.email);
    return reply({ok:true},200);
  }catch{return reply({error:'Could not link this profile. Check the saved email and existing portal accounts.'},409);}
};
