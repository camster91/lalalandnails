type EmailEvent={
 MessageID?:string;ID?:number;FromFull?:{Email?:string};Subject?:string;
 StrippedTextReply?:string;TextBody?:string;Email?:string;Inactive?:boolean;Type?:string;
 Metadata?:{studio_message_id?:string};
};
export async function ingestEmailEvent(db:D1Database,kind:'inbound'|'bounce',event:EmailEvent){
 const providerId=event.MessageID;
 if(typeof providerId!=='string'||!providerId||providerId.length>255)return false;
 if(kind==='inbound'){
  const from=event.FromFull?.Email?.trim().toLowerCase();
  const body=(event.StrippedTextReply||event.TextBody||'').trim();
  if(!from||!body)return false;
  await db.prepare(`INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body,channel,direction,status,provider_id)
   SELECT ?,client_id,?,?,'email','in','received',? FROM portal_identities WHERE email=?`)
   .bind('email-in:'+providerId,(event.Subject||'Email reply').slice(0,200),body.slice(0,12000),providerId,from).run();
  return true;
 }
 const recipient=event.Email?.trim().toLowerCase();
 if(!recipient||!Number.isSafeInteger(event.ID))return false;
 const lookup=`SELECT m.id FROM client_messages m JOIN portal_identities i USING(client_id)
  WHERE i.email=? AND m.direction='out' AND (m.provider_id=? OR (m.id=? AND m.status='sending')) LIMIT 1`;
 const local=Number(event.Metadata?.studio_message_id)||0;
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO studio_email_bounces(provider_event,message_id,recipient,inactive,received_at)
   SELECT ?,id,?,?,? FROM (${lookup})`).bind(String(event.ID),recipient,+!!event.Inactive,Date.now(),recipient,providerId,local),
  db.prepare("UPDATE client_messages SET status='bounced',provider_id=? WHERE id=(SELECT message_id FROM studio_email_bounces WHERE provider_event=?)").bind(providerId,String(event.ID)),
 ]);
 return true;
}
