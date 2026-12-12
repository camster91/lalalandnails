// One-week repair policy: a completed visit can get a free repair booked within 7 days of the visit.
import { torontoDate } from './crm.ts';
import { StudioError } from './studio-validation.ts';

export const REPAIR_DAYS = 7;
const DAY = 86_400_000;
export const repairSchema = [
  `CREATE TABLE IF NOT EXISTS studio_repairs (
 repair_id TEXT PRIMARY KEY REFERENCES studio_appointments(id), original_id TEXT NOT NULL REFERENCES studio_appointments(id),
 created_at INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS studio_repairs_original ON studio_repairs(original_id)`,
];

/** Last moment a free repair can be booked for a visit that started at `start`. */
export const repairDeadline = (start: number) => start + REPAIR_DAYS * DAY;

export async function bookRepair(
  db: D1Database,
  input: { appointmentId: string; start: number; duration: number },
  actor: string,
  now = Date.now(),
) {
  const original = await db
    .prepare("SELECT a.id,a.client_id,a.start_at,a.status,a.service_name FROM studio_appointments a JOIN studio_clients c ON c.id=a.client_id WHERE a.id=? AND c.archived_at IS NULL")
    .bind(input.appointmentId)
    .first<{ id: string; client_id: string; start_at: number; status: string; service_name: string }>();
  if (!original) throw new StudioError('This appointment is unavailable.', 404);
  if (original.status !== 'completed') throw new StudioError('Mark the visit as completed before booking a free repair.');
  if (await db.prepare('SELECT 1 FROM studio_repairs WHERE repair_id=?').bind(original.id).first())
    throw new StudioError('This is already a repair visit.');
  if (await db.prepare('SELECT 1 FROM studio_repairs r JOIN studio_appointments a ON a.id=r.repair_id WHERE r.original_id=? AND a.status!=\'cancelled\'').bind(original.id).first())
    throw new StudioError('A free repair is already booked for this visit.');
  if (now > repairDeadline(original.start_at))
    throw new StudioError(`The free repair week ended ${torontoDate(new Date(repairDeadline(original.start_at)))}. Book a regular visit instead.`);
  if (input.start < now - 3_600_000) throw new StudioError('Choose a time that has not passed.');

  // A private, inactive service keeps repairs off the public menu and out of booking value.
  let service = await db
    .prepare("SELECT id FROM studio_services WHERE name='Free repair' AND archived_at IS NULL")
    .first<{ id: string }>();
  const statements: D1PreparedStatement[] = [];
  const serviceId = service?.id ?? crypto.randomUUID();
  if (!service)
    statements.push(
      db
        .prepare("INSERT INTO studio_services(id,version,name,category,description,price_cents,duration,buffer,active) VALUES(?,?,'Free repair','Repairs','Free repair within one week of a visit.',0,?,0,0)")
        .bind(serviceId, now, input.duration),
    );
  const id = crypto.randomUUID();
  const end = input.start + input.duration * 60_000;
  const notes = `Free repair for the ${torontoDate(new Date(original.start_at))} ${original.service_name} visit.`;
  statements.push(
    db
      .prepare("INSERT INTO studio_appointments(id,version,client_id,service_id,local_date,start_at,end_at,blocked_until,service_name,price_cents,notes,status) VALUES(?,?,?,?,?,?,?,?,'Free repair',0,?,'confirmed')")
      .bind(id, now, original.client_id, serviceId, torontoDate(new Date(input.start)), input.start, end, end, notes),
    db.prepare('INSERT INTO studio_repairs(repair_id,original_id,created_at) VALUES(?,?,?)').bind(id, original.id, now),
    db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), now, actor, 'repair.book', id),
  );
  try {
    await db.batch(statements);
  } catch (error) {
    const message = String(error);
    if (message.includes('studio_overlap') || message.includes('booking_day_unavailable'))
      throw new StudioError('Something else is already booked at this time. Check the calendar first.', 409);
    throw error;
  }
  return { id, version: now };
}
