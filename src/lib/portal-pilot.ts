import {env} from 'cloudflare:workers';
export const sessionCookie='__Host-lala-client';
export const pilotWaiver={
  version:'staging-1',
  wording:'This is a staging exercise with fictional appointments. I acknowledge that this signature tests the client portal. No treatment is authorised by this sample.',
};
export function pilotEnabled(url:URL){
  return !!env.PORTAL_PILOT_SECRET && url.origin===env.PORTAL_PILOT_ORIGIN &&
    !['lalalandnails.ca','www.lalalandnails.ca'].includes(url.hostname);
}
