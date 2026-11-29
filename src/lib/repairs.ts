import {torontoDate} from './crm.ts';

export const repairSchema=[
  `CREATE TABLE IF NOT EXISTS studio_warranties(
    appointment_id TEXT PRIMARY KEY REFERENCES studio_appointments(id),
    deadline TEXT NOT NULL, policy TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS studio_repairs(
    appointment_id TEXT PRIMARY KEY REFERENCES studio_warranties(appointment_id),
    submitted_at INTEGER NOT NULL,nails TEXT NOT NULL,description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','approved','declined')),
    reply TEXT NOT NULL DEFAULT '',reviewed_by TEXT,reviewed_at INTEGER,photo BLOB,photo_mime TEXT)`,
  `CREATE TABLE IF NOT EXISTS studio_repair_updates(id TEXT PRIMARY KEY,appointment_id TEXT NOT NULL REFERENCES studio_repairs(appointment_id),created_at INTEGER NOT NULL,message TEXT NOT NULL,photo BLOB,photo_mime TEXT)`,
];
const snapshot="INSERT OR IGNORE INTO studio_warranties(appointment_id,deadline,policy)";
export const warrantyMigration=[
  ...['INSERT','UPDATE'].map(event=>`CREATE TRIGGER IF NOT EXISTS studio_warranty_${event.toLowerCase()}
    AFTER ${event} ON studio_appointments
    WHEN NEW.status='completed' AND NEW.local_date IS NOT NULL BEGIN
    ${snapshot} VALUES(NEW.id,date(NEW.local_date,'+7 days'),'seven-day-v1'); END`),
  `${snapshot} SELECT id,date(local_date,'+7 days'),'seven-day-v1' FROM studio_appointments
    WHERE status='completed' AND local_date IS NOT NULL`,
];
export type CoveredVisit={id:string;service_name:string;local_date:string;deadline:string;status:string|null;reply:string|null;repair_start:number|null};
export async function coveredVisits(db:D1Database,client:string){
  return (await db.prepare(`SELECT a.id,a.service_name,a.local_date,w.deadline,r.status,r.reply,s.start_at AS repair_start
    FROM studio_appointments a JOIN studio_warranties w ON w.appointment_id=a.id
    LEFT JOIN studio_repairs r ON r.appointment_id=a.id LEFT JOIN studio_repair_slots s ON s.appointment_id=a.id
    WHERE a.client_id=? AND a.status='completed' ORDER BY a.start_at DESC LIMIT 100`)
    .bind(client).all<CoveredVisit>()).results;
}
export async function fileRepair(db:D1Database,client:string,appointment:string,nails:string,description:string,now=Date.now(),photo?:{bytes:ArrayBuffer;mime:string},staff?:string){
  if(!nails.trim()||nails.length>120||!description.trim()||description.length>1200)return false;
  const insert=db.prepare(`INSERT INTO studio_repairs(appointment_id,submitted_at,nails,description,photo,photo_mime)
    SELECT a.id,?,?,?,?,? FROM studio_appointments a JOIN studio_warranties w ON w.appointment_id=a.id
    WHERE a.id=? AND a.client_id=? AND a.status='completed' AND ? BETWEEN a.local_date AND w.deadline
    ON CONFLICT(appointment_id) DO NOTHING`)
    .bind(now,nails.trim(),description.trim(),photo?.bytes??null,photo?.mime??null,appointment,client,torontoDate(new Date(now)));
  if(staff)await db.batch([insert,db.prepare("INSERT INTO studio_activity(id,created_at,actor,action,record_id) SELECT ?,?,?,?,? WHERE changes()>0").bind(crypto.randomUUID(),Date.now(),staff,'repair.record-original-contact',appointment)]);
  else await insert.run();
  return !!await db.prepare(`SELECT 1 FROM studio_repairs r JOIN studio_appointments a ON a.id=r.appointment_id
    WHERE a.client_id=? AND a.id=?`).bind(client,appointment).first();
}

export type RepairUpdate={id:string;appointment_id:string;message:string;created_at:number;has_photo:number};
export async function repairUpdates(db:D1Database,client?:string){
 const query=db.prepare(`SELECT u.id,u.appointment_id,u.message,u.created_at,u.photo IS NOT NULL AS has_photo
 FROM studio_repair_updates u JOIN studio_appointments a ON a.id=u.appointment_id
 ${client?'WHERE a.client_id=?':''} ORDER BY u.created_at,u.id`);
 return (await (client?query.bind(client):query).all<RepairUpdate>()).results;
}
export async function appendRepairUpdate(db:D1Database,client:string,visit:string,id:string,message:string,photo?:{bytes:ArrayBuffer;mime:string}){
 if(!/^[0-9a-f-]{36}$/i.test(id)||(!message.trim()&&!photo)||message.length>1200)return false;
 await db.prepare(`INSERT INTO studio_repair_updates(id,appointment_id,created_at,message,photo,photo_mime)
 SELECT ?,a.id,?,?,?,? FROM studio_appointments a JOIN studio_repairs r ON a.id=r.appointment_id
 WHERE a.client_id=? AND a.id=? ON CONFLICT(id) DO NOTHING`).bind(id,Date.now(),message.trim(),photo?.bytes??null,photo?.mime??null,client,visit).run();
 return !!await db.prepare('SELECT 1 FROM studio_repair_updates u JOIN studio_appointments a ON a.id=u.appointment_id WHERE u.id=? AND a.client_id=? AND a.id=?').bind(id,client,visit).first();
}
