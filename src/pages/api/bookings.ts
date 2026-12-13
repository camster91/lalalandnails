import type {APIRoute} from 'astro';
import {env} from 'cloudflare:workers';
import {getD1} from '../../lib/db';
import {studioReady} from '../../lib/studio-db';
import {handleBookingRequest} from '../../lib/booking-request';
import {textEnv,textSender} from '../../lib/texts';
import {emailSettings,mailer} from '../../lib/emails';
export const POST:APIRoute=({request})=>handleBookingRequest(request,{
 db:getD1(),ready:studioReady,allowDraft:import.meta.env.DEV,
 send:async message=>{if(!env.BOOKING_EMAIL)throw Error('Email binding unavailable');await env.BOOKING_EMAIL.send(message);},
 // Texts Bianca only when texts are on and an alert number is saved in Studio settings.
 // The client's own "we got it" email, only when emails are switched on.
 clientMail:async mail=>{const send=mailer(await emailSettings(getD1()),env.BOOKING_EMAIL);if(send)await send(mail);},
 alert:async body=>{const saved=await textEnv(getD1());const text=textSender(saved);if(text&&saved.STUDIO_ALERT_PHONE)await text(saved.STUDIO_ALERT_PHONE,body);},
});
