import {torontoInstant} from './studio-validation.ts';
export const repairSlotTable=`CREATE TABLE IF NOT EXISTS studio_repair_slots(
  day TEXT PRIMARY KEY,start_at INTEGER NOT NULL,end_at INTEGER NOT NULL CHECK(end_at>start_at),
  appointment_id TEXT UNIQUE REFERENCES studio_repairs(appointment_id))`;

export const repairCapacity=[
  ...['INSERT','UPDATE'].map(event=>`CREATE TRIGGER IF NOT EXISTS repair_slot_conflict_${event}
    BEFORE ${event} ON studio_repair_slots BEGIN
    SELECT RAISE(ABORT,'repair_overlap') WHERE
    EXISTS(SELECT 1 FROM studio_appointments WHERE status!='cancelled' AND start_at<NEW.end_at AND blocked_until>NEW.start_at)
    OR EXISTS(SELECT 1 FROM studio_blocks WHERE archived_at IS NULL AND start_at<NEW.end_at AND end_at>NEW.start_at)
    OR EXISTS(SELECT 1 FROM booking_requests WHERE capacity_released=0 AND status!='declined' AND requested_start<NEW.end_at AND requested_end>NEW.start_at);
    END`),
  ...[
    ['studio_appointments',"NEW.status!='cancelled'",'start_at','blocked_until'],
    ['studio_blocks','NEW.archived_at IS NULL','start_at','end_at'],
    ['booking_requests',"NEW.capacity_released=0 AND NEW.status!='declined'",'requested_start','requested_end'],
  ].flatMap(([table,active,start,end])=>['INSERT','UPDATE'].map(event=>`CREATE TRIGGER IF NOT EXISTS repair_capacity_${table}_${event}
    BEFORE ${event} ON ${table} WHEN ${active} BEGIN
    SELECT RAISE(ABORT,'booking_day_unavailable') WHERE EXISTS(SELECT 1 FROM studio_repair_slots
    WHERE start_at<NEW.${end} AND end_at>NEW.${start}); END`)),
];
export async function offerRepairSlot(db:D1Database,date:string,time:string,now=Date.now()){
  if(!/^20\d\d-\d\d-\d\d$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||time>'23:30')return false;
  const day=new Date(date+'T12:00Z');
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==date||[0,6].includes(day.getUTCDay()))return false;
  const start=torontoInstant(date,time);
  if(start<=now)return false;
  const result=await db.prepare(`INSERT INTO studio_repair_slots(day,start_at,end_at) VALUES(?,?,?)
    ON CONFLICT(day) DO UPDATE SET start_at=excluded.start_at,end_at=excluded.end_at WHERE appointment_id IS NULL`)
    .bind(date,start,start+1800000).run();
  return !!result.meta.changes;
}
export async function bookRepairSlot(db:D1Database,client:string,id:string,day:string,now=Date.now()){
  const result=await db.prepare(`UPDATE studio_repair_slots SET appointment_id=? WHERE day=? AND start_at>?
    AND appointment_id IS NULL AND NOT EXISTS(SELECT 1 FROM studio_repair_slots WHERE appointment_id=?)
    AND EXISTS(SELECT 1 FROM studio_repairs r JOIN studio_appointments a ON a.id=r.appointment_id
    WHERE r.appointment_id=? AND r.status='approved' AND a.client_id=?)`)
    .bind(id,day,now,id,id,client).run();
  return !!result.meta.changes;
}
