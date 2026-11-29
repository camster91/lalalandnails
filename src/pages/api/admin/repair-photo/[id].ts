import type {APIRoute} from 'astro';
import {getStaffAccess,privateHeaders} from '../../../../lib/auth';
import {getD1} from '../../../../lib/db';
import {pilotEnabled} from '../../../../lib/portal-pilot';
import {studioReady} from '../../../../lib/studio-db';
export const prerender=false;
export const GET:APIRoute=async({url,request,params})=>{
  if(!pilotEnabled(url))return new Response(null,{status:404,headers:privateHeaders});
  if(!(await getStaffAccess(request)).user)return new Response(null,{status:401,headers:privateHeaders});
  await studioReady();
  const row=await getD1().prepare(url.searchParams.get('update')==='1'?'SELECT photo,photo_mime FROM studio_repair_updates WHERE id=? AND photo IS NOT NULL':'SELECT photo,photo_mime FROM studio_repairs WHERE appointment_id=? AND photo IS NOT NULL')
    .bind(params.id).first<{photo:number[]|ArrayBuffer;photo_mime:string}>();
  if(!row)return new Response(null,{status:404,headers:privateHeaders});
  return new Response(new Uint8Array(row.photo),{headers:{...privateHeaders,'Content-Type':row.photo_mime,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}});
};
