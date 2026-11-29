export const communicationsSchema=[
 `CREATE TABLE IF NOT EXISTS studio_campaign_visits(client_id TEXT PRIMARY KEY REFERENCES studio_clients(id),campaign TEXT NOT NULL REFERENCES campaign_drafts(id),visited_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS studio_campaign_bookings(request_id TEXT PRIMARY KEY REFERENCES booking_requests(id),campaign TEXT NOT NULL REFERENCES campaign_drafts(id))`,
 `CREATE TRIGGER IF NOT EXISTS campaign_request_attribution AFTER INSERT ON portal_requests BEGIN
 INSERT OR IGNORE INTO studio_campaign_bookings SELECT NEW.request_id,campaign FROM studio_campaign_visits WHERE client_id=NEW.client_id AND visited_at>=unixepoch()*1000-604800000;
 DELETE FROM studio_campaign_visits WHERE client_id=NEW.client_id; END`,
 `CREATE TABLE IF NOT EXISTS studio_email_bounces(provider_event TEXT PRIMARY KEY,message_id INTEGER NOT NULL REFERENCES client_messages(id),recipient TEXT NOT NULL,inactive INTEGER NOT NULL,received_at INTEGER NOT NULL)`,
 `CREATE INDEX IF NOT EXISTS studio_email_suppression ON studio_email_bounces(recipient,inactive)`,
 `CREATE TABLE IF NOT EXISTS campaign_drafts(id TEXT PRIMARY KEY,subject TEXT NOT NULL,body TEXT NOT NULL,channel TEXT NOT NULL,segment TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'draft',due INTEGER NOT NULL)`,

 `CREATE TABLE IF NOT EXISTS client_contact(client_id TEXT PRIMARY KEY REFERENCES studio_clients(id),mobile TEXT UNIQUE,channel TEXT NOT NULL DEFAULT 'email',email_marketing INTEGER NOT NULL DEFAULT 0,sms_marketing INTEGER NOT NULL DEFAULT 0,unsubscribe_key TEXT NOT NULL UNIQUE)`,
 `CREATE TABLE IF NOT EXISTS consent_history(id INTEGER PRIMARY KEY,client_id TEXT NOT NULL,recorded_at INTEGER NOT NULL,email_marketing INTEGER NOT NULL,sms_marketing INTEGER NOT NULL,source TEXT NOT NULL,wording TEXT NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS client_messages(id INTEGER PRIMARY KEY,event_key TEXT NOT NULL UNIQUE,client_id TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,channel TEXT NOT NULL DEFAULT 'preferred',direction TEXT NOT NULL DEFAULT 'out',status TEXT NOT NULL DEFAULT 'queued',due INTEGER NOT NULL DEFAULT 0,campaign TEXT,provider_id TEXT,attempts INTEGER DEFAULT 0)`,
 `CREATE TABLE IF NOT EXISTS push_devices(endpoint TEXT PRIMARY KEY,client_id TEXT NOT NULL,session_digest TEXT NOT NULL)`,
 `CREATE TRIGGER IF NOT EXISTS remove_session_push AFTER DELETE ON portal_sessions BEGIN DELETE FROM push_devices WHERE session_digest=OLD.digest; END`,
 `CREATE TRIGGER IF NOT EXISTS receipt_event AFTER INSERT ON portal_requests BEGIN INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body) VALUES('request:'||NEW.request_id,NEW.client_id,'Request received','Bianca has received your appointment request. Open your portal for details.');END`,
 `CREATE TRIGGER IF NOT EXISTS repair_event AFTER UPDATE OF status ON studio_repairs WHEN OLD.status<>NEW.status BEGIN INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body) SELECT 'repair:'||NEW.appointment_id||NEW.status,client_id,'Repair request update','Bianca reviewed your repair request. Open your portal to see her reply.' FROM studio_appointments WHERE id=NEW.appointment_id;END`,
 `CREATE TRIGGER IF NOT EXISTS invitation_event AFTER UPDATE ON studio_memberships WHEN NEW.state='invited' AND (NEW.invite_until IS NOT OLD.invite_until OR OLD.state!='invited') BEGIN INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body) VALUES('invite:'||NEW.client_id||NEW.invite_until,NEW.client_id,'Your maintenance invitation','A three-week maintenance time is available. Review the invitation in your portal.'); END`,
 ...['INSERT','UPDATE'].map(event=>`CREATE TRIGGER IF NOT EXISTS appointment_message_${event} AFTER ${event} ON studio_appointments WHEN EXISTS(SELECT 1 FROM portal_identities WHERE client_id=NEW.client_id)
 ${event==='UPDATE'?"AND (OLD.status<>NEW.status OR OLD.start_at<>NEW.start_at)":''} BEGIN
 UPDATE client_messages SET status='cancelled' WHERE event_key LIKE 'reminder:'||NEW.id||':%' AND status='queued';
 INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body) VALUES('visit:'||NEW.id||':'||NEW.version,NEW.client_id,'Appointment update','Your visit has been updated. Open your portal for the latest details.');
 INSERT OR IGNORE INTO client_messages(event_key,client_id,subject,body,due) SELECT 'reminder:'||NEW.id||':'||NEW.version,NEW.client_id,'Appointment reminder','Your appointment is tomorrow. Check your portal for the time.',NEW.start_at-86400000 WHERE NEW.status='confirmed' AND NEW.start_at-86400000>unixepoch()*1000;END`),
];
export const consentText='I agree to receive La La Land Nail Hub offers and rebooking promotions through the channels selected. I can unsubscribe at any time.';
export async function saveContact(db:D1Database,id:string,channel:string,email:boolean,sms:boolean){
 const old=await db.prepare('SELECT mobile FROM client_contact WHERE client_id=?').bind(id).first<{mobile:string|null}>();
 if(!['email','sms','push'].includes(channel)||((sms||channel==='sms')&&!old?.mobile))return false;
 if(channel==='push'&&!await db.prepare('SELECT 1 FROM push_devices WHERE client_id=?').bind(id).first())return false;
 await db.batch([
 db.prepare(`INSERT INTO client_contact(client_id,channel,email_marketing,sms_marketing,unsubscribe_key) VALUES(?,?,?,?,?)
 ON CONFLICT(client_id) DO UPDATE SET channel=excluded.channel,email_marketing=excluded.email_marketing,sms_marketing=excluded.sms_marketing`).bind(id,channel,+email,+sms,crypto.randomUUID()),
 db.prepare("INSERT INTO consent_history(client_id,recorded_at,email_marketing,sms_marketing,source,wording) VALUES(?,?,?,?,'portal',?)").bind(id,Date.now(),+email,+sms,consentText)]);
 return true;
}
export const audienceSql=(segment:string)=>segment==='members'?" AND EXISTS(SELECT 1 FROM studio_memberships m WHERE m.client_id=c.client_id AND state='active')":
 segment==='returning'?" AND EXISTS(SELECT 1 FROM studio_appointments a WHERE a.client_id=c.client_id AND status='completed')":'';
export function eligibleAudience(channel:string,segment:string){
 if(!['email','sms'].includes(channel)||!['all','members','returning'].includes(segment))throw Error('Invalid audience');
 return ' FROM client_contact c JOIN portal_identities i USING(client_id) WHERE c.'+(channel==='email'?'email_marketing':'sms_marketing')+'=1'+audienceSql(segment);
}
