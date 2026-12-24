// Private client page reached by a link Bianca texts. No passwords, no client accounts.
// Only a SHA-256 digest of each link is stored; a new link replaces the old one.
import { tokenDigest } from './studio-feed.ts';
import { StudioError } from './studio-validation.ts';
import { latestWaiver, waiverCurrent } from './waiver.ts';

export const portalSchema = [
  `CREATE TABLE IF NOT EXISTS studio_client_links (
 token_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES studio_clients(id), created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL, revoked_at INTEGER, created_by TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS studio_client_links_client ON studio_client_links(client_id)`,
  // A client's ask to change or cancel a visit. Bianca handles it; nothing changes by itself.
  `CREATE TABLE IF NOT EXISTS studio_client_asks (
 id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, client_id TEXT NOT NULL REFERENCES studio_clients(id),
 appointment_id TEXT NOT NULL REFERENCES studio_appointments(id), kind TEXT NOT NULL CHECK(kind IN ('change','cancel')),
 note TEXT NOT NULL DEFAULT '', done_at INTEGER, done_by TEXT
)`,
  `CREATE INDEX IF NOT EXISTS studio_client_asks_open ON studio_client_asks(done_at, created_at)`,
  `CREATE TABLE IF NOT EXISTS studio_client_forms (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES studio_clients(id), submitted_at INTEGER NOT NULL,
 sensitivities TEXT NOT NULL DEFAULT '', health_notes TEXT NOT NULL DEFAULT '',
 policy_agreed INTEGER NOT NULL CHECK(policy_agreed=1), photo_consent INTEGER NOT NULL DEFAULT 0,
 marketing_consent INTEGER NOT NULL DEFAULT 0
)`,
];

export const LINK_DAYS = 365;
const DAY = 86_400_000;
const tokenPattern = /^[a-f0-9]{64}$/;

export async function createClientLink(
  db: D1Database,
  clientId: string,
  actor: string,
  now = Date.now(),
  { days = LINK_DAYS, keepOthers = false } = {},
) {
  const client = await db
    .prepare('SELECT id FROM studio_clients WHERE id=? AND archived_at IS NULL')
    .bind(clientId)
    .first<{ id: string }>();
  if (!client) throw new StudioError('Client not found.', 404);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await db.batch([
    ...(keepOthers ? [] : [db.prepare('UPDATE studio_client_links SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL').bind(now, clientId)]),
    db
      .prepare('INSERT INTO studio_client_links(token_hash,client_id,created_at,expires_at,created_by) VALUES(?,?,?,?,?)')
      .bind(await tokenDigest(token), clientId, now, now + days * DAY, actor),
    db
      .prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)')
      .bind(crypto.randomUUID(), now, actor, keepOthers ? 'client.signin' : 'client.link', clientId),
  ]);
  return { id: clientId, version: null, token };
}

type LinkRow = { client_id: string; name: string; sensitivities: string; photo_consent_at: number | null; marketing_consent_at: number | null };

async function findLink(db: D1Database, token: string, now: number) {
  if (!tokenPattern.test(token)) return null;
  return db
    .prepare(
      `SELECT l.client_id,c.name,c.sensitivities,c.photo_consent_at,c.marketing_consent_at FROM studio_client_links l
 JOIN studio_clients c ON c.id=l.client_id WHERE l.token_hash=? AND l.revoked_at IS NULL AND l.expires_at>? AND c.archived_at IS NULL`,
    )
    .bind(await tokenDigest(token), now)
    .first<LinkRow>();
}

export type PortalVisit = { id: string; start_at: number; end_at: number; service_name: string; price_cents: number; asked: 'change' | 'cancel' | null };
export type PastVisit = { start_at: number; service_name: string; status: string };
export type PortalView = {
  firstName: string;
  upcoming: PortalVisit[];
  past: PastVisit[];
  lastVisit: number | null;
  formDone: boolean;
  answers: { sensitivities: string; health: string };
  photoConsent: boolean;
  marketingConsent: boolean;
  waiver: { signedAt: number | null; signedName: string; current: boolean };
};

export async function portalView(db: D1Database, token: string, now = Date.now()): Promise<PortalView | null> {
  const link = await findLink(db, token, now);
  if (!link) return null;
  const [upcoming, past, last, form, signed] = await Promise.all([
    db
      .prepare(
        `SELECT a.id,a.start_at,a.end_at,a.service_name,a.price_cents,
 (SELECT k.kind FROM studio_client_asks k WHERE k.appointment_id=a.id AND k.done_at IS NULL ORDER BY k.created_at DESC LIMIT 1) asked
 FROM studio_appointments a WHERE a.client_id=? AND a.status='confirmed' AND a.end_at>? ORDER BY a.start_at LIMIT 3`,
      )
      .bind(link.client_id, now)
      .all<PortalVisit>(),
    db
      .prepare("SELECT start_at,service_name,status FROM studio_appointments WHERE client_id=? AND status IN ('completed','cancelled') AND start_at<=? ORDER BY start_at DESC LIMIT 10")
      .bind(link.client_id, now)
      .all<PastVisit>(),
    db.prepare("SELECT MAX(start_at) last FROM studio_appointments WHERE client_id=? AND status='completed'").bind(link.client_id).first<{ last: number | null }>(),
    db
      .prepare('SELECT sensitivities,health_notes FROM studio_client_forms WHERE client_id=? ORDER BY submitted_at DESC LIMIT 1')
      .bind(link.client_id)
      .first<{ sensitivities: string; health_notes: string }>(),
    latestWaiver(db, link.client_id),
  ]);
  return {
    firstName: link.name.trim().split(/\s+/)[0] || 'there',
    upcoming: upcoming.results,
    past: past.results,
    lastVisit: last?.last ?? null,
    formDone: !!form,
    answers: { sensitivities: form?.sensitivities ?? '', health: form?.health_notes ?? '' },
    photoConsent: link.photo_consent_at != null,
    marketingConsent: link.marketing_consent_at != null,
    waiver: {
      signedAt: signed?.signed_at ?? null,
      signedName: signed?.signed_name ?? '',
      current: waiverCurrent(signed?.signed_at ?? null, last?.last ?? null, signed?.version ?? null, now),
    },
  };
}

const clean = (value: FormDataEntryValue | null, max: number) => {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  if (text.length > max) throw new StudioError(`Please keep each answer under ${max} characters.`);
  return text;
};

export async function saveClientForm(db: D1Database, token: string, data: FormData, now = Date.now()) {
  const link = await findLink(db, token, now);
  if (!link) throw new StudioError('This link has expired. Please ask Bianca for a new one.', 404);
  if (data.get('policy') !== 'yes') throw new StudioError('Please tick the box to say you have read the visit notes.');
  const sensitivities = clean(data.get('sensitivities'), 500);
  const health = clean(data.get('health'), 500);
  const photo = data.get('photo') === 'yes';
  const marketing = data.get('marketing') === 'yes';
  const count = await db
    .prepare('SELECT COUNT(*) n FROM studio_client_forms WHERE client_id=? AND submitted_at>?')
    .bind(link.client_id, now - DAY)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 10) throw new StudioError('Too many changes today. Please text Bianca instead.', 429);
  const stamp = new Date(now).toISOString().slice(0, 10);
  const added = sensitivities && !link.sensitivities.includes(sensitivities)
    ? `${link.sensitivities ? link.sensitivities + '\n' : ''}From client form ${stamp}: ${sensitivities}`.slice(-1000)
    : link.sensitivities;
  await db.batch([
    db
      .prepare('INSERT INTO studio_client_forms(id,client_id,submitted_at,sensitivities,health_notes,policy_agreed,photo_consent,marketing_consent) VALUES(?,?,?,?,?,1,?,?)')
      .bind(crypto.randomUUID(), link.client_id, now, sensitivities, health, photo ? 1 : 0, marketing ? 1 : 0),
    db
      .prepare(
        `UPDATE studio_clients SET version=MAX(?,version+1),sensitivities=?,
 photo_consent_at=CASE WHEN ?=1 THEN COALESCE(photo_consent_at,?) ELSE NULL END,
 marketing_consent_at=CASE WHEN ?=1 THEN COALESCE(marketing_consent_at,?) ELSE NULL END WHERE id=?`,
      )
      .bind(now, added, photo ? 1 : 0, now, marketing ? 1 : 0, now, link.client_id),
    db
      .prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)')
      .bind(crypto.randomUUID(), now, 'client', 'client.form', link.client_id),
  ]);
}

/** A client asks to change or cancel one upcoming visit. Bianca decides; the visit itself is not changed. */
export async function saveClientAsk(db: D1Database, token: string, data: FormData, now = Date.now()) {
  const link = await findLink(db, token, now);
  if (!link) throw new StudioError('This link has expired. Please ask Bianca for a new one.', 404);
  const kind = data.get('kind');
  if (kind !== 'change' && kind !== 'cancel') throw new StudioError('Please choose change or cancel.');
  const note = clean(data.get('note'), 300);
  const visit = await db
    .prepare("SELECT id,start_at,service_name FROM studio_appointments WHERE id=? AND client_id=? AND status='confirmed' AND start_at>?")
    .bind(String(data.get('visit') ?? ''), link.client_id, now)
    .first<{ id: string; start_at: number; service_name: string }>();
  if (!visit) throw new StudioError('That visit can no longer be changed here. Please text Bianca.', 409);
  const open = await db.prepare('SELECT kind FROM studio_client_asks WHERE appointment_id=? AND done_at IS NULL').bind(visit.id).first();
  if (open) throw new StudioError("You've already asked about this visit. Bianca will get back to you.", 409);
  const count = await db.prepare('SELECT COUNT(*) n FROM studio_client_asks WHERE client_id=? AND created_at>?').bind(link.client_id, now - DAY).first<{ n: number }>();
  if ((count?.n ?? 0) >= 5) throw new StudioError('Too many requests today. Please text Bianca instead.', 429);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT INTO studio_client_asks(id,created_at,client_id,appointment_id,kind,note) VALUES(?,?,?,?,?,?)').bind(id, now, link.client_id, visit.id, kind, note),
    db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), now, 'client', `client.ask-${kind}`, visit.id),
  ]);
  return { id, kind, note, name: link.name, startAt: visit.start_at, service: visit.service_name };
}

/** Bianca marks a client's ask as handled. */
export async function markAskDone(db: D1Database, id: unknown, actor: string, now = Date.now()) {
  const r = await db.prepare('UPDATE studio_client_asks SET done_at=?,done_by=? WHERE id=? AND done_at IS NULL').bind(now, actor, String(id ?? '')).run();
  if (!r.meta.changes) throw new StudioError('This was already handled. Refresh to see the latest.', 409);
  await db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), now, actor, 'client.ask-done', String(id)).run();
}

/** Open asks for the studio's Today screen. */
export async function openAsks(db: D1Database) {
  const rows = await db
    .prepare(
      `SELECT k.id,k.kind,k.note,k.created_at createdAt,a.start_at startAt,a.service_name service,c.name,c.phone,c.email
 FROM studio_client_asks k JOIN studio_appointments a ON a.id=k.appointment_id JOIN studio_clients c ON c.id=k.client_id
 WHERE k.done_at IS NULL ORDER BY k.created_at LIMIT 50`,
    )
    .all();
  return rows.results;
}

/**
 * Email sign-in: finds the client by email and makes a 7-day link.
 * Returns null when there is no match or too many links were asked for, so callers say the same thing either way.
 */
export async function signInLink(db: D1Database, email: string, now = Date.now()) {
  const client = await db
    .prepare('SELECT id,name FROM studio_clients WHERE email=? AND archived_at IS NULL')
    .bind(email)
    .first<{ id: string; name: string }>();
  if (!client) return null;
  const recent = await db
    .prepare("SELECT COUNT(*) n FROM studio_activity WHERE action='client.signin' AND record_id=? AND created_at>?")
    .bind(client.id, now - 3_600_000)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= 3) return null;
  const { token } = await createClientLink(db, client.id, 'client', now, { days: 7, keepOthers: true });
  return { name: client.name, token };
}

/** Up to 10 sign-in emails a day from one network. Raw addresses are never stored. */
export async function allowSignIn(db: D1Database, address: string, now = Date.now()) {
  const day = Math.floor(now / DAY);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`signin:${day}:${address}`));
  const key = 'signin:' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  await db.prepare('DELETE FROM chat_rate_limits WHERE expires_at<=?').bind(now).run();
  const row = await db
    .prepare('INSERT INTO chat_rate_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=MIN(chat_rate_limits.count+1,11) RETURNING count')
    .bind(key, (day + 1) * DAY)
    .first<{ count: number }>();
  return !!row && row.count <= 10;
}
