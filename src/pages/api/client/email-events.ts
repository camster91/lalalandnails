import type {APIRoute} from 'astro';
import {env} from 'cloudflare:workers';
import {pilotEnabled} from '../../../lib/portal-pilot';
import {ingestEmailEvent} from '../../../lib/email-events';
import {studioReady} from '../../../lib/studio-db';
import {getD1} from '../../../lib/db';
export const POST:APIRoute=async({request,url})=>{
 const secret=env.STUDIO_EMAIL_WEBHOOK_SECRET;
 if(!secret||!pilotEnabled(url))return new Response(null,{status:404});
 if(request.headers.get('Authorization')!=='Basic '+btoa('studio:'+secret))return new Response(null,{status:401});
 const kind=url.searchParams.get('kind');
 if(kind!=='inbound'&&kind!=='bounce')return new Response(null,{status:400});
 let event;try{event=await request.json();}catch{return new Response(null,{status:400});}
 if(!event||typeof event!=='object')return new Response(null,{status:400});
 await studioReady();
 return new Response(null,{status:await ingestEmailEvent(getD1(),kind,event)?204:400});
};
