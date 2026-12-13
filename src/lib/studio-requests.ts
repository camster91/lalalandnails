import { torontoDate } from './crm.ts';
import { normalizePhone } from './phone.ts';
import { StudioError, torontoInstant } from './studio-validation.ts';

/**
 * One-step handling of an online booking request.
 * confirm   – upcoming request: book it (client + appointment made for you).
 * attended  – past request: the client came in (completed appointment).
 * no-show   – past request: it was booked but the client didn't come.
 * not-booked – the request never became a booking (releases the day).
 * Running it twice never creates a second appointment.
 */
export type RequestOutcome = 'confirm' | 'attended' | 'no-show' | 'not-booked';
export const requestOutcomes: RequestOutcome[] = ['confirm', 'attended', 'no-show', 'not-booked'];

type Lead = {
  id: string; name: string; phone: string | null; email: string | null; status: string; notes: string;
  preferred_date: string; preferred_time: string; requested_start: number | null; updated_at: number;
};

export async function resolveRequest(
  db: D1Database,
  input: { leadId: string; outcome: RequestOutcome; priceCents: number | null },
  actor: string,
  now = Date.now(),
) {
  const lead = await db
    .prepare('SELECT id,name,phone,email,status,notes,preferred_date,preferred_time,requested_start,updated_at FROM booking_requests WHERE id=? AND archived_at IS NULL')
    .bind(input.leadId)
    .first<Lead>();
  if (!lead) throw new StudioError('This request is unavailable. Refresh and try again.', 409);

  // Idempotent: a request only ever gets one appointment.
  const existing = await db.prepare('SELECT id,version,status,client_id FROM studio_appointments WHERE lead_id=?').bind(lead.id).first<{ id: string; version: number; status: string; client_id: string }>();
  if (existing) return { id: existing.id, version: existing.version, clientId: existing.client_id, already: true };
  if (lead.status === 'declined') throw new StudioError('This request was already marked as not booked.', 409);

  const start = lead.requested_start ?? (lead.preferred_date && lead.preferred_time ? torontoInstant(lead.preferred_date, lead.preferred_time) : null);
  const past = start !== null && start <= now;
  const version = Math.max(now, lead.updated_at + 1);
  const audit = (action: string, recordId: string) =>
    db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), version, actor, action, recordId);

  if (input.outcome === 'not-booked') {
    const r = await db.batch([
      db.prepare("UPDATE booking_requests SET status='declined',capacity_released=1,updated_at=? WHERE id=? AND archived_at IS NULL AND status!='declined'").bind(version, lead.id),
      audit('request.not-booked', lead.id),
    ]);
    if (!r[0].meta.changes) throw new StudioError('This request changed. Refresh and try again.', 409);
    return { id: lead.id, version, already: false };
  }

  if (start === null) throw new StudioError('This request has no date. Use Add booking instead.');
  if (input.outcome === 'confirm' && past) throw new StudioError('This date has passed. Choose Came in, No-show or Not booked.');
  if (input.outcome !== 'confirm' && !past) throw new StudioError('This appointment is still upcoming. Confirm it instead.');

  const detail = await db.prepare('SELECT selection_json FROM booking_request_details WHERE request_id=?').bind(lead.id).first<{ selection_json: string }>();
  let selection: { serviceName?: string; total?: number | null; lines?: { label: string }[]; shape?: string } = {};
  try { selection = detail ? JSON.parse(detail.selection_json) : {}; } catch { selection = {}; }
  const serviceName = String(selection.serviceName || 'Appointment').slice(0, 120);
  const estimate = typeof selection.total === 'number' && Number.isFinite(selection.total) ? Math.round(selection.total * 100) : null;
  const price = input.priceCents ?? estimate ?? (input.outcome === 'no-show' ? 0 : null);
  if (price === null) throw new StudioError('There is no estimate for this request. Enter the agreed price.');

  const statements: D1PreparedStatement[] = [];

  // Client: reuse by phone or email, otherwise create from the request.
  const phone = lead.phone ? normalizePhone(lead.phone) : null;
  const email = lead.email ? lead.email.trim().toLowerCase() : null;
  const found = await db
    .prepare('SELECT id,archived_at FROM studio_clients WHERE (phone IS NOT NULL AND phone=?) OR (email IS NOT NULL AND email=?) ORDER BY archived_at IS NOT NULL LIMIT 1')
    .bind(phone, email)
    .first<{ id: string; archived_at: number | null }>();
  const clientId = found?.id ?? crypto.randomUUID();
  if (!found) {
    if (!phone && !email) throw new StudioError('This request has no phone or email. Add the client first.');
    statements.push(db.prepare("INSERT INTO studio_clients(id,version,created_at,name,phone,email,notes) VALUES(?,?,?,?,?,?,'Added from an online booking request.')").bind(clientId, version, version, lead.name, phone, email));
  } else if (found.archived_at) {
    statements.push(db.prepare('UPDATE studio_clients SET archived_at=NULL,version=? WHERE id=?').bind(version, clientId));
  }
  // A returning client who gave an email this time: keep it, unless another client already uses it.
  if (found && email)
    statements.push(db.prepare("UPDATE studio_clients SET email=? WHERE id=? AND (email IS NULL OR email='') AND NOT EXISTS(SELECT 1 FROM studio_clients WHERE email=?)").bind(email, clientId, email));

  // Service: reuse the matching menu item, otherwise keep a private (inactive) one so the menu isn't required.
  const service = await db
    .prepare('SELECT id,buffer FROM studio_services WHERE name=? AND archived_at IS NULL ORDER BY active DESC LIMIT 1')
    .bind(serviceName)
    .first<{ id: string; buffer: number }>();
  const serviceId = service?.id ?? crypto.randomUUID();
  if (!service)
    statements.push(db.prepare("INSERT INTO studio_services(id,version,name,category,description,price_cents,duration,buffer,active) VALUES(?,?,?,'Online requests','Added automatically from an online booking request.',?,120,0,0)").bind(serviceId, version, serviceName, estimate));

  const status = input.outcome === 'confirm' ? 'confirmed' : input.outcome === 'attended' ? 'completed' : 'no-show';
  const end = start + 120 * 60000;
  const notes = [
    selection.lines?.length ? `Requested: ${selection.lines.map((l) => l.label).join(', ')}` : '',
    selection.shape && selection.shape !== 'Not sure' ? `Shape: ${selection.shape}` : '',
    lead.notes ? `Client note: ${lead.notes}` : '',
  ].filter(Boolean).join('\n').slice(0, 2000);
  const appointmentId = crypto.randomUUID();
  statements.push(
    db.prepare("INSERT INTO studio_appointments(id,version,client_id,service_id,lead_id,local_date,start_at,end_at,blocked_until,service_name,price_cents,notes,status) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM booking_requests WHERE id=? AND archived_at IS NULL AND status!='declined')")
      .bind(appointmentId, version, clientId, serviceId, lead.id, torontoDate(new Date(start)), start, end, end + (service?.buffer ?? 0) * 60000, serviceName, price, notes, status, lead.id),
    db.prepare("UPDATE booking_requests SET status=?,capacity_released=1,updated_at=? WHERE id=? AND archived_at IS NULL AND status!='declined'")
      .bind(input.outcome === 'attended' ? 'completed' : 'confirmed', version, lead.id),
    db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM studio_appointments WHERE id=?)').bind(crypto.randomUUID(), version, actor, `request.${input.outcome}`, appointmentId, appointmentId),
  );

  try {
    const results = await db.batch(statements);
    if (!results.at(-3)!.meta.changes) throw new StudioError('This request changed. Refresh and try again.', 409);
  } catch (error) {
    if (error instanceof StudioError) throw error;
    const message = String(error);
    if (message.includes('UNIQUE') && message.includes('lead_id')) {
      const again = await db.prepare('SELECT id,version,client_id FROM studio_appointments WHERE lead_id=?').bind(lead.id).first<{ id: string; version: number; client_id: string }>();
      if (again) return { id: again.id, version: again.version, clientId: again.client_id, already: true };
    }
    if (message.includes('studio_overlap') || message.includes('booking_day_unavailable'))
      throw new StudioError('Something else is already booked at this time. Check the calendar first.', 409);
    if (message.includes('UNIQUE')) throw new StudioError('Someone else just saved this. Refresh and try again.', 409);
    throw error;
  }
  return { id: appointmentId, version, clientId, already: false };
}
