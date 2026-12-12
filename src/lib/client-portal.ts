// Private client page reached by a link Bianca texts. No passwords, no client accounts.
// Only a SHA-256 digest of each link is stored; a new link replaces the old one.
import { tokenDigest } from './studio-feed.ts';
import { StudioError } from './studio-validation.ts';

export const portalSchema = [
  `CREATE TABLE IF NOT EXISTS studio_client_links (
 token_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES studio_clients(id), created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL, revoked_at INTEGER, created_by TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS studio_client_links_client ON studio_client_links(client_id)`,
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

export async function createClientLink(db: D1Database, clientId: string, actor: string, now = Date.now()) {
  const client = await db
    .prepare('SELECT id FROM studio_clients WHERE id=? AND archived_at IS NULL')
    .bind(clientId)
    .first<{ id: string }>();
  if (!client) throw new StudioError('Client not found.', 404);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await db.batch([
    db.prepare('UPDATE studio_client_links SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL').bind(now, clientId),
    db
      .prepare('INSERT INTO studio_client_links(token_hash,client_id,created_at,expires_at,created_by) VALUES(?,?,?,?,?)')
      .bind(await tokenDigest(token), clientId, now, now + LINK_DAYS * DAY, actor),
    db
      .prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)')
      .bind(crypto.randomUUID(), now, actor, 'client.link', clientId),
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

export type PortalVisit = { start_at: number; end_at: number; service_name: string; price_cents: number };
export type PortalView = {
  firstName: string;
  upcoming: PortalVisit[];
  lastVisit: number | null;
  formDone: boolean;
  answers: { sensitivities: string; health: string };
  photoConsent: boolean;
  marketingConsent: boolean;
};

export async function portalView(db: D1Database, token: string, now = Date.now()): Promise<PortalView | null> {
  const link = await findLink(db, token, now);
  if (!link) return null;
  const [upcoming, last, form] = await Promise.all([
    db
      .prepare("SELECT start_at,end_at,service_name,price_cents FROM studio_appointments WHERE client_id=? AND status='confirmed' AND end_at>? ORDER BY start_at LIMIT 3")
      .bind(link.client_id, now)
      .all<PortalVisit>(),
    db.prepare("SELECT MAX(start_at) last FROM studio_appointments WHERE client_id=? AND status='completed'").bind(link.client_id).first<{ last: number | null }>(),
    db
      .prepare('SELECT sensitivities,health_notes FROM studio_client_forms WHERE client_id=? ORDER BY submitted_at DESC LIMIT 1')
      .bind(link.client_id)
      .first<{ sensitivities: string; health_notes: string }>(),
  ]);
  return {
    firstName: link.name.trim().split(/\s+/)[0] || 'there',
    upcoming: upcoming.results,
    lastVisit: last?.last ?? null,
    formDone: !!form,
    answers: { sensitivities: form?.sensitivities ?? '', health: form?.health_notes ?? '' },
    photoConsent: link.photo_consent_at != null,
    marketingConsent: link.marketing_consent_at != null,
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
