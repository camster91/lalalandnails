import {requestWindow,BookingSlotError} from './booking-availability.ts';
import {torontoDate} from './crm.ts';
import {resolveRequest} from './studio-requests.ts';
import {createClientLink} from './client-portal.ts';
import {bookRepair} from './studio-repairs.ts';
import {addStarterServices} from './studio-services.ts';
import {
  StudioError,
  torontoInstant,
  type StudioCommand,
} from "./studio-validation.ts";
export async function saveStudioCommand(
  c: StudioCommand,
  db: D1Database,
  actor: string,
) {
  if (c.action === "request.resolve")
    return resolveRequest(db, c, actor);
  if (c.action === "repair.book")
    return bookRepair(db, c, actor);
  if (c.action === "client.link")
    return createClientLink(db, c.clientId, actor);
  if (c.action === "services.starter")
    return addStarterServices(db, actor);
  const id = c.id ?? crypto.randomUUID(),
    now = Math.max(Date.now(), (c.version ?? 0) + 1);
  let mutation: D1PreparedStatement;
  const insert = (table: string, cols: string[], values: unknown[]) =>
    db
      .prepare(
        `INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
      )
      .bind(...values);
  const update = (table: string, cols: string[], values: unknown[]) =>
    db
      .prepare(
        `UPDATE ${table} SET ${cols.map((x) => `${x}=?`).join(",")} WHERE id=? AND version=?`,
      )
      .bind(...values, id, c.version);
  switch (c.action) {
    case "lead.create":
      mutation = insert(
        "booking_requests",
        [
          "id",
          "created_at",
          "updated_at",
          "name",
          "phone",
          "contact_method",
          "lead_source",
          "preferred_date",
          "preferred_time",
          "notes",
          "consent_at",
        ],
        [
          id,
          now,
          now,
          c.name,
          c.phone,
          c.contactMethod,
          c.source.toLowerCase(),
          "",
          "",
          `Source: ${c.source}\n${c.notes}`,
          now,
        ],
      );
      break;
    case "client.save": {
      const cols = [
        "version",
        "name",
        "phone",
        "email",
        "notes",
        "preferences",
        "sensitivities",
        "marketing_consent_at",
        "photo_consent_at",
      ];
      const values = [
        now,
        c.name,
        c.phone,
        c.email,
        c.notes,
        c.preferences,
        c.sensitivities,
        c.marketingConsent ? now : null,
        c.photoConsent ? now : null,
      ];
      mutation = c.id
        ? db
            .prepare(
              "UPDATE studio_clients SET version=?,name=?,phone=?,email=?,notes=?,preferences=?,sensitivities=?,marketing_consent_at=CASE WHEN ? THEN COALESCE(marketing_consent_at,?) ELSE NULL END,photo_consent_at=CASE WHEN ? THEN COALESCE(photo_consent_at,?) ELSE NULL END WHERE id=? AND version=?",
            )
            .bind(
              now,
              c.name,
              c.phone,
              c.email,
              c.notes,
              c.preferences,
              c.sensitivities,
              c.marketingConsent ? 1 : 0,
              now,
              c.photoConsent ? 1 : 0,
              now,
              id,
              c.version,
            )
        : insert(
            "studio_clients",
            ["id", "created_at", ...cols],
            [id, now, ...values],
          );
      break;
    }
    case "service.save": {
      const cols = [
        "version",
        "name",
        "category",
        "description",
        "price_cents",
        "duration",
        "buffer",
        "active",
      ];
      const values = [
        now,
        c.name,
        c.category,
        c.description,
        c.priceCents,
        c.duration,
        c.buffer,
        c.active ? 1 : 0,
      ];
      mutation = c.id
        ? update("studio_services", cols, values)
        : insert("studio_services", ["id", ...cols], [id, ...values]);
      break;
    }
    case "appointment.save": {
      const service = await db
        .prepare(
          "SELECT * FROM studio_services WHERE id=? AND archived_at IS NULL AND (active=1 OR id=(SELECT service_id FROM studio_appointments WHERE id=?))",
        )
        .bind(c.serviceId, c.id ?? "")
        .first<{
          name: string;
          duration: number;
          buffer: number;
          price_cents: number;
        }>();
      const client = await db
        .prepare(
          "SELECT id FROM studio_clients WHERE id=? AND archived_at IS NULL",
        )
        .bind(c.clientId)
        .first();
      if (!service || !client)
        throw new StudioError(
          "Choose an active client and a configured service.",
        );
      let linkedRequest=c.leadId;
      let previousStart: number|undefined;
      let previousPrice:number|undefined,previousService:string|undefined;
      if(c.id){const previous=await db.prepare('SELECT lead_id,start_at,price_cents,service_id FROM studio_appointments WHERE id=?').bind(c.id).first<{lead_id:string|null;start_at:number;price_cents:number;service_id:string}>();linkedRequest=previous?.lead_id||null;previousStart=previous?.start_at;previousPrice=previous?.price_cents;previousService=previous?.service_id;}
      let publicBlock=false;
      if(linkedRequest){
        const lead=await db.prepare('SELECT id,requested_start FROM booking_requests WHERE id=? AND archived_at IS NULL').bind(linkedRequest).first<{id:string;requested_start:number|null}>();
        if(!lead)throw new StudioError('This enquiry is unavailable.',409);
        publicBlock=lead.requested_start!=null;
      }
      if(publicBlock){
        if(!c.id){const details=await db.prepare('SELECT request_id FROM booking_request_details WHERE request_id=?').bind(linkedRequest).first();if(details&&c.priceCents===null)throw new StudioError('Enter the agreed price, including any extras, before confirming this request.');}
        if(service.duration>120)throw new StudioError('Choose a service that fits within the two-hour request block.');
        if(previousStart!==c.start){
          const localTime=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Toronto',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(c.start));
          try{requestWindow(torontoDate(new Date(c.start)),localTime);}catch(error){throw new StudioError(error instanceof BookingSlotError?error.message:'Choose a valid two-hour block.');}
        }
      }
      const duration=publicBlock?120:service.duration;
      const cols = [
        "version",
        "client_id",
        "service_id",
        "start_at",
        "local_date",
        "end_at",
        "blocked_until",
        "service_name",
        "price_cents",
        "notes",
      ];
      const values = [
        now,
        c.clientId,
        c.serviceId,
        c.start,
        torontoDate(new Date(c.start)),
        c.start + duration * 60000,
        c.start + (duration + service.buffer) * 60000,
        service.name,
        c.priceCents ?? (previousService===c.serviceId&&previousPrice!==undefined?previousPrice:service.price_cents),
        c.notes,
      ];
      mutation = c.id
        ? update("studio_appointments", cols, values)
        : insert(
            "studio_appointments",
            ["id", "lead_id", ...cols],
            [id, c.leadId, ...values],
          );
      break;
    }
    case "appointment.status":
      mutation = update(
        "studio_appointments",
        ["version", "status"],
        [now, c.status],
      );
      break;
    case "block.save": {
      const cols = ["version", "start_at", "end_at", "label"];
      const vals = [now, c.start, c.end, c.label];
      mutation = c.id
        ? update("studio_blocks", cols, vals)
        : insert("studio_blocks", ["id", ...cols], [id, ...vals]);
      break;
    }
    case "waitlist.save": {
      const client = await db
        .prepare(
          "SELECT id FROM studio_clients WHERE id=? AND archived_at IS NULL",
        )
        .bind(c.clientId)
        .first();
      if (!client) throw new StudioError("Choose an active client.");
      mutation = c.id
        ? update(
            "studio_waitlist",
            ["version", "client_id", "service_id", "notes", "consent_at"],
            [now, c.clientId, c.serviceId, c.notes, now],
          )
        : insert(
            "studio_waitlist",
            ["id", "version", "client_id", "service_id", "notes", "consent_at"],
            [id, now, c.clientId, c.serviceId, c.notes, now],
          );
      break;
    }
    case "record.archive":
    case "record.restore": {
      const tables = {
        client: "studio_clients",
        service: "studio_services",
        block: "studio_blocks",
        waitlist: "studio_waitlist",
      };
      mutation = update(
        tables[c.entity as keyof typeof tables],
        ["version", "archived_at"],
        [now, c.action === "record.restore" ? null : now],
      );
      break;
    }
    case "payment.remove":
      // For a mistyped amount. The activity log keeps who removed it and when.
      mutation = db.prepare("DELETE FROM studio_payments WHERE id=?").bind(id);
      break;
    case "payment.record":
      mutation = insert(
        "studio_payments",
        [
          "id",
          "created_at",
          "appointment_id",
          "amount_cents",
          "method",
          "reference",
        ],
        [id, now, c.appointmentId, c.amountCents, c.method, c.reference],
      );
      break;
  }
  const audit = db
    .prepare(
      "INSERT INTO studio_activity(id,created_at,actor,action,record_id) SELECT ?,?,?,?,? WHERE changes()>0",
    )
    .bind(crypto.randomUUID(), now, actor, c.action, id);
  try {
    const statements = [mutation!, audit];
    if (c.action === "appointment.save" && c.leadId && !c.id)
      statements.push(
        db
          .prepare(
            "UPDATE booking_requests SET status='confirmed',capacity_released=1,updated_at=? WHERE id=?",
          )
          .bind(now, c.leadId),
      );
    const result = await db.batch(statements);
    if (!result[0].meta.changes)
      throw new StudioError(
        "This record changed or is unavailable. Refresh before trying again.",
        409,
      );
    return { id, version: now };
  } catch (error) {
    if (error instanceof StudioError) throw error;
    if (String(error).includes("booking_day_unavailable")) throw new StudioError("That day or block is unavailable. Review the existing request or choose another day.",409);
    const message = String(error);
    if (message.includes("studio_overlap"))
      throw new StudioError(
        "This time overlaps an appointment, buffer or blocked time.",
        409,
      );
    if (message.includes("UNIQUE"))
      throw new StudioError(
        "A matching record already exists. Select it instead of creating a duplicate.",
        409,
      );
    if (message.includes("FOREIGN KEY"))
      throw new StudioError("The linked record is unavailable.", 409);
    throw error;
  }
}
export async function studioSnapshot(
  db: D1Database,
  date: string,
  query = "",
  page = 1,
) {
  const all = async (sql: string, ...args: unknown[]) =>
    (
      await db
        .prepare(sql)
        .bind(...args)
        .all()
    ).results;
  // Calendar month and client pagination are bounded; dashboard totals use independent COUNT queries.
  const month = date.slice(0, 7);
  const start = torontoInstant(month + "-01", "00:00");
  const next = new Date(month + "-01T12:00Z");
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = torontoInstant(next.toISOString().slice(0, 10), "00:00");
  const q = query.trim().slice(0, 80);
  const clients = await all(
    "SELECT * FROM studio_clients WHERE archived_at IS NULL AND (instr(lower(name),lower(?))>0 OR instr(phone,?)>0 OR instr(lower(email),lower(?))>0) ORDER BY name,id LIMIT 50 OFFSET ?",
    q,
    q,
    q,
    (page - 1) * 50,
  );
  const clientCount = await db
    .prepare(
      "SELECT COUNT(*) total FROM studio_clients WHERE archived_at IS NULL AND (instr(lower(name),lower(?))>0 OR instr(phone,?)>0 OR instr(lower(email),lower(?))>0)",
    )
    .bind(q, q, q)
    .first();
  const appointments = await all(
    `SELECT a.*,c.name client_name,c.phone,c.email,(SELECT COALESCE(SUM(p.amount_cents),0) FROM studio_payments p WHERE p.appointment_id=a.id) paid_cents,(SELECT r.original_id FROM studio_repairs r WHERE r.repair_id=a.id) repair_of,(SELECT COUNT(*) FROM studio_repairs r JOIN studio_appointments ra ON ra.id=r.repair_id WHERE r.original_id=a.id AND ra.status!='cancelled') repairs FROM studio_appointments a JOIN studio_clients c ON c.id=a.client_id WHERE a.start_at>=? AND a.start_at<? ORDER BY start_at,id LIMIT 1000`,
    start,
    end,
  );
  const attention = await all(
    "SELECT id,name,phone,email,contact_method contactMethod,lead_source leadSource,preferred_date preferredDate,preferred_time preferredTime,notes,status,created_at createdAt,updated_at updatedAt,admin_note adminNote,follow_up_date followUpDate FROM booking_requests WHERE archived_at IS NULL AND (status='pending' OR (follow_up_date<=? AND status NOT IN ('completed','declined','confirmed'))) ORDER BY CASE WHEN follow_up_date<=? THEN 0 ELSE 1 END,created_at DESC LIMIT 10",
    date,
    date,
  );
  const report = await db
    .prepare(
      "SELECT COUNT(*) completed,COALESCE(SUM(price_cents),0) booking_value FROM studio_appointments WHERE status='completed' AND start_at>=? AND start_at<?",
    )
    .bind(start, end)
    .first();
  const serviceReport = await all(
    "SELECT service_name,COUNT(*) completed,SUM(price_cents) booking_value FROM studio_appointments WHERE status='completed' AND start_at>=? AND start_at<? GROUP BY service_name",
    start,
    end,
  );
  const paid = await db
    .prepare(
      "SELECT COALESCE(SUM(amount_cents),0) total FROM studio_payments WHERE created_at>=? AND created_at<?",
    )
    .bind(start, end)
    .first();

  // Clients who came in 3 to 17 weeks ago and have nothing booked: a nudge list, never sent automatically.
  const dueClients = await all(
    `SELECT c.id,c.name,c.phone,MAX(a.start_at) last_visit FROM studio_clients c JOIN studio_appointments a ON a.client_id=c.id AND a.status='completed' AND a.price_cents>0
 WHERE c.archived_at IS NULL AND c.phone IS NOT NULL AND NOT EXISTS(SELECT 1 FROM studio_appointments f WHERE f.client_id=c.id AND f.status='confirmed' AND f.end_at>?)
 GROUP BY c.id HAVING last_visit<=? AND last_visit>=? ORDER BY last_visit LIMIT 5`,
    Date.now(),
    Date.now() - 21 * 86400000,
    Date.now() - 120 * 86400000,
  );
  return {
    date,
    dueClients,
    clients,
    // Everyone, for the client picker: the list above is one searched page.
    clientChoices: await all("SELECT id,name,phone FROM studio_clients WHERE archived_at IS NULL ORDER BY name,id LIMIT 2000"),
    clientCount,
    clientPage: page,
    attention,
    report,
    serviceReport,
    paid,
    services: await all(
      "SELECT * FROM studio_services WHERE archived_at IS NULL ORDER BY category,name",
    ),
    appointments,
    blocks: await all(
      "SELECT * FROM studio_blocks WHERE archived_at IS NULL AND end_at>? AND start_at<? ORDER BY start_at LIMIT 1000",
      start,
      end,
    ),
    waitlist: await all(
      "SELECT w.*,c.name client_name FROM studio_waitlist w JOIN studio_clients c ON c.id=w.client_id WHERE w.archived_at IS NULL ORDER BY consent_at LIMIT 250",
    ),
    payments: await all(
      "SELECT * FROM studio_payments WHERE (created_at>=? AND created_at<?) OR appointment_id IN (SELECT id FROM studio_appointments WHERE start_at>=? AND start_at<?) ORDER BY created_at LIMIT 2000",
      start,
      end,
      start,
      end,
    ),
    activity: await all(
      "SELECT * FROM studio_activity ORDER BY created_at DESC LIMIT 40",
    ),
  };
}
