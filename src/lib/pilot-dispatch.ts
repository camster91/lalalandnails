import {deliverNext} from './studio-delivery';
import {studioReady} from './studio-db';
export async function drain(env:Cloudflare.Env){
 if(env.PORTAL_DISPATCH_ENABLED!=='true'||env.PORTAL_PILOT_ORIGIN!=='https://lalalandnails-portal-pilot.camster915391.workers.dev')return;
 await studioReady();
 for(let i=0;i<10;i++){
  if(await deliverNext(env.DB,env.PORTAL_PILOT_ORIGIN)==='Queue clear')break;
 }
}
