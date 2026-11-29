import {bookingTimes,bookingPolicy} from './booking-policy.ts';
import {torontoInstant} from './studio-validation.ts';
import {torontoDate} from './crm.ts';

export const membershipSchema=[
 `CREATE TABLE IF NOT EXISTS membership_confirmations(appointment_id TEXT PRIMARY KEY REFERENCES studio_appointments(id))`,
 `CREATE TABLE IF NOT EXISTS studio_memberships(client_id TEXT PRIMARY KEY REFERENCES studio_clients(id),
 joined INTEGER NOT NULL,preferences TEXT NOT NULL DEFAULT '',state TEXT NOT NULL DEFAULT 'waiting'
 CHECK(state IN ('waiting','invited','active','paused')),first_day TEXT,slot_time TEXT,service_id TEXT REFERENCES studio_services(id),
 price_cents INTEGER,duration INTEGER,buffer INTEGER,invite_until INTEGER)`,
 `CREATE TABLE IF NOT EXISTS membership_skips(client_id TEXT NOT NULL REFERENCES studio_memberships(client_id),day TEXT NOT NULL,PRIMARY KEY(client_id,day))`,
 // A 21-day series rolls through the same horizon as public booking. Release unconfirmed dates at noon UTC two days before.
 `CREATE VIEW IF NOT EXISTS membership_priority AS WITH RECURSIVE dates(day) AS
 (SELECT date('now','-1 day') UNION ALL SELECT date(day,'+1 day') FROM dates WHERE day<date('now','+92 days'))
 SELECT d.day,m.client_id,m.slot_time FROM dates d JOIN studio_memberships m
 ON d.day>=m.first_day AND (julianday(d.day)-julianday(m.first_day))%21=0
 WHERE (m.state='active' OR (m.state='invited' AND m.invite_until>unixepoch()*1000))
 AND unixepoch(d.day,'-2 days','+12 hours')>unixepoch()
 AND NOT EXISTS(SELECT 1 FROM membership_skips s WHERE s.client_id=m.client_id AND s.day=d.day)`,
];
export const membershipCapacity=['INSERT','UPDATE'].flatMap(event=>[
 `CREATE TRIGGER IF NOT EXISTS member_public_${event} BEFORE ${event} ON booking_requests WHEN NEW.requested_start IS NOT NULL AND NEW.capacity_released=0 AND NEW.status!='declined' BEGIN
 SELECT RAISE(ABORT,'booking_day_unavailable') WHERE EXISTS(SELECT 1 FROM membership_priority WHERE day=NEW.preferred_date); END`,
 `CREATE TRIGGER IF NOT EXISTS member_staff_${event} BEFORE ${event} ON studio_appointments WHEN NEW.status='confirmed' BEGIN
 SELECT RAISE(ABORT,'booking_day_unavailable') WHERE EXISTS(SELECT 1 FROM membership_priority WHERE day=NEW.local_date AND client_id<>NEW.client_id); END`,
]);
export async function joinList(db:D1Database,id:string,prefs:string){
 await db.prepare(`INSERT INTO studio_memberships(client_id,joined,preferences) VALUES(?,?,?) ON CONFLICT(client_id)
 DO UPDATE SET preferences=excluded.preferences WHERE state='waiting'`).bind(id,Date.now(),prefs.trim().slice(0,180)).run();
}
export async function inviteMember(db:D1Database,id:string,date:string,time:string,service:string){
 const noon=Date.parse(date+'T12:00Z'),now=Date.now(),deadline=noon-2*86400000;
 if(!/^20\d\d-\d\d-\d\d$/.test(date)||!Number.isFinite(noon)||new Date(noon).toISOString().slice(0,10)!==date||
 [0,6].includes(new Date(noon).getUTCDay())||deadline<=now||noon>now+bookingPolicy.horizonDays*86400000||!bookingTimes.includes(time))return false;
 const r=await db.prepare(`UPDATE studio_memberships AS m SET state='invited',first_day=?,slot_time=?,service_id=?,
 price_cents=(SELECT price_cents FROM studio_services WHERE id=?),duration=(SELECT duration FROM studio_services WHERE id=?),
 buffer=(SELECT buffer FROM studio_services WHERE id=?),invite_until=?
 WHERE client_id=? AND (state IN ('waiting','paused') OR (state='invited' AND invite_until<=?))
 AND EXISTS(SELECT 1 FROM studio_services WHERE id=? AND active=1 AND archived_at IS NULL AND duration+buffer<=120)
 AND NOT EXISTS(SELECT 1 FROM studio_memberships other WHERE other.client_id!=m.client_id AND (other.state='active' OR
 (other.state='invited' AND other.invite_until>?)) AND (julianday(other.first_day)-julianday(?))%21=0)
 AND NOT EXISTS(SELECT 1 FROM studio_appointments WHERE local_date>=? AND status!='cancelled' AND (julianday(local_date)-julianday(?))%21=0)
 AND NOT EXISTS(SELECT 1 FROM booking_requests WHERE preferred_date>=? AND requested_start IS NOT NULL AND capacity_released=0 AND status!='declined'
 AND (julianday(preferred_date)-julianday(?))%21=0)`)
 .bind(date,time,service,service,service,service,Math.min(now+48*3600000,deadline),id,now,service,now,date,date,date,date,date).run();
 return !!r.meta.changes;
}
export async function confirmMemberVisit(db:D1Database,client:string,day:string){
 const m=await db.prepare(`SELECT m.slot_time,m.duration,m.buffer FROM membership_priority p JOIN studio_memberships m USING(client_id)
 WHERE p.client_id=? AND p.day=? AND m.state='active'`).bind(client,day).first<{slot_time:string;duration:number;buffer:number}>();
 if(!m)return false;
 const start=torontoInstant(day,m.slot_time);
 if(start<=Date.now()||day<torontoDate())return false;
 const appointmentId=crypto.randomUUID();
 const result=await db.batch([db.prepare(`INSERT INTO studio_appointments(id,version,client_id,service_id,local_date,start_at,end_at,blocked_until,service_name,price_cents,status)
 SELECT ?,1,m.client_id,m.service_id,?,?,?,?,s.name,m.price_cents,'confirmed' FROM studio_memberships m JOIN studio_services s ON s.id=m.service_id
 JOIN membership_priority p ON p.client_id=m.client_id WHERE m.client_id=? AND m.state='active' AND p.day=? AND p.slot_time=?`)
 .bind(appointmentId,day,start,start+m.duration*60000,start+(m.duration+m.buffer)*60000,client,day,m.slot_time),
 db.prepare('INSERT INTO membership_confirmations SELECT id FROM studio_appointments WHERE id=?').bind(appointmentId)]);
 return !!result[0].meta.changes;
}

// Move one confirmed visit. The original date is released while the series anchor stays fixed.
export async function moveMemberVisit(db:D1Database,client:string,id:string,day:string,time:string){
 const {requestWindow}=await import('./booking-availability.ts');
 const w=requestWindow(day,time);
 const a=await db.prepare(`SELECT a.local_date,a.start_at,a.end_at,a.blocked_until,a.version
 FROM studio_appointments a JOIN studio_memberships m ON m.client_id=a.client_id
 JOIN membership_confirmations f ON f.appointment_id=a.id
 WHERE a.id=? AND a.client_id=? AND a.status='confirmed' AND a.start_at>? AND m.state='active'`)
 .bind(id,client,Date.now()+86400000).first<{local_date:string;start_at:number;end_at:number;blocked_until:number;version:number}>();
 if(!a||a.local_date===day)return false;
 const result=await db.batch([
 db.prepare(`UPDATE studio_appointments SET local_date=?,start_at=?,end_at=?,blocked_until=?,version=version+1
 WHERE id=? AND client_id=? AND version=? AND status='confirmed'
 AND NOT EXISTS(SELECT 1 FROM membership_priority WHERE day=?)`)
 .bind(day,w.start,w.start+a.end_at-a.start_at,w.start+a.blocked_until-a.start_at,id,client,a.version,day),
 db.prepare('INSERT OR IGNORE INTO membership_skips(client_id,day) SELECT ?,? WHERE changes()>0').bind(client,a.local_date),
 ]);
 return !!result[0].meta.changes;
}
