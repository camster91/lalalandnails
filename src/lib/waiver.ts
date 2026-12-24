// Client consent and liability waiver, signed on the private client page.
// The wording comes from a template Bianca bought; only the changes listed in the pull request were made.
// It has not been checked by a lawyer. A new VERSION is needed whenever the wording changes.
import { tokenDigest } from './studio-feed.ts';
import { StudioError } from './studio-validation.ts';

export const WAIVER_VERSION = '2026-12-24';
const BUSINESS = 'La La Land Nail Hub';

export const waiver = {
  title: 'Client Consent, Assumption of Risk & Liability Waiver',
  subtitle: 'Dry Manicure & Gel Services',
  sections: [
    {
      heading: '1. Service Description & Acknowledgment',
      paragraphs: [
        'I am requesting and consenting to receive nail services including dry (waterless) manicures, electric file (e-file) cuticle preparation, and gel nail polish/overlay application, including soft gel tips. I understand that these services utilize precision electric files, specialized diamond bits, trimming tools, and UV/LED curing lamps.',
      ],
    },
    {
      heading: '2. Assumption of Risk & Health Disclosure',
      paragraphs: [
        `I understand that while extreme care, strict sanitation, and professional techniques are used, cosmetic nail services carry inherent risks. I acknowledge and accept that this consent and liability release applies to all current and future appointments for the duration of my time as a client at ${BUSINESS}.`,
        'I further understand and agree that a new form must be completed and signed: (a) at the start of each new calendar year, or (b) if a period of six (6) consecutive months or more elapses between appointments, whichever occurs first.',
        'Under these conditions, I acknowledge and accept the following for all provided services:',
      ],
      bullets: [
        'E-File & Dry Prep Work: Dry and precision cuticle care involves detailed work near delicate skin. Minor micro-tears, temporary skin sensitivity, heat friction, or mild redness may occur.',
        'Chemicals & Gel Curing: Curing gel products under UV/LED light involves exposure to light and localized heat spikes. Gel products may cause rare skin reactions or contact allergies.',
        'Health Disclosures: I confirm that I have fully disclosed all medical conditions, including diabetes, neuropathy, circulatory/vascular issues, blood thinner usage, active skin conditions (eczema, psoriasis, open wounds), pregnancy, or known chemical allergies. I agree to notify the technician of any changes to my medical history prior to future appointments.',
      ],
    },
    {
      heading: '3. Client Responsibilities & Aftercare',
      bullets: [
        'I agree to notify the technician immediately during the service if I experience any pain, burning, heat, or discomfort.',
        'I agree to follow all post-service aftercare guidelines, including applying daily cuticle oil and avoiding home picking or peeling of gel enhancements.',
        'I understand that peeling, picking, or improperly forcing off gel or overlays will damage my natural nail plate, for which the technician and salon are not responsible.',
      ],
    },
    {
      heading: '4. Release of Liability & Waiver',
      paragraphs: [
        `By signing below, I voluntarily assume all risks associated with receiving these cosmetic services. I hereby release, waive, and hold harmless ${BUSINESS}, its owners, and technicians from any and all liability, claims, or demands arising out of skin irritation, allergic reactions, accidental micro-cuts, or post-service nail damage, except in cases of proven gross negligence.`,
      ],
    },
  ] as { heading: string; paragraphs?: string[]; bullets?: string[] }[],
  agree: 'I have carefully read, fully understand, and voluntarily agree to all terms of this Consent and Liability Waiver.',
};

/** Plain-text copy of exactly what the client saw, saved with each signature. */
export function waiverText() {
  const lines = [waiver.title, waiver.subtitle, ''];
  for (const s of waiver.sections) {
    lines.push(s.heading, ...(s.paragraphs ?? []), ...(s.bullets ?? []).map((b) => `- ${b}`), '');
  }
  lines.push(`[x] ${waiver.agree}`);
  return lines.join('\n');
}

export const waiverSchema = [
  `CREATE TABLE IF NOT EXISTS studio_client_waivers (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES studio_clients(id), signed_at INTEGER NOT NULL,
 signed_name TEXT NOT NULL, version TEXT NOT NULL, waiver_text TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS studio_client_waivers_client ON studio_client_waivers(client_id, signed_at)`,
];

const DAY = 86_400_000;
const SIX_MONTHS = 183 * DAY;
const torontoYear = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric' }).format(n);

/**
 * The waiver's own rule: sign again each calendar year, or after six months or more between visits.
 * A signature counts until a new year starts, or until six months pass since the later of signing and the last visit.
 */
export function waiverCurrent(signedAt: number | null, lastVisit: number | null, version: string | null, now = Date.now()) {
  if (signedAt == null || version !== WAIVER_VERSION) return false;
  if (torontoYear(signedAt) !== torontoYear(now)) return false;
  return now - Math.max(signedAt, lastVisit ?? 0) < SIX_MONTHS;
}

const tokenPattern = /^[a-f0-9]{64}$/;

export async function saveWaiver(db: D1Database, token: string, data: FormData, now = Date.now()) {
  if (!tokenPattern.test(token)) throw new StudioError('This link has expired. Please ask Bianca for a new one.', 404);
  const link = await db
    .prepare(
      `SELECT l.client_id FROM studio_client_links l JOIN studio_clients c ON c.id=l.client_id
 WHERE l.token_hash=? AND l.revoked_at IS NULL AND l.expires_at>? AND c.archived_at IS NULL`,
    )
    .bind(await tokenDigest(token), now)
    .first<{ client_id: string }>();
  if (!link) throw new StudioError('This link has expired. Please ask Bianca for a new one.', 404);
  if (data.get('agree') !== 'yes') throw new StudioError('Please tick the box to say you agree to the waiver.');
  const name = typeof data.get('signature') === 'string' ? String(data.get('signature')).replace(/\s+/g, ' ').trim() : '';
  if (name.length < 2) throw new StudioError('Please type your full name to sign.');
  if (name.length > 120) throw new StudioError('Please keep your name under 120 characters.');
  const count = await db
    .prepare('SELECT COUNT(*) n FROM studio_client_waivers WHERE client_id=? AND signed_at>?')
    .bind(link.client_id, now - DAY)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 5) throw new StudioError('Too many tries today. Please text Bianca instead.', 429);
  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare('INSERT INTO studio_client_waivers(id,client_id,signed_at,signed_name,version,waiver_text) VALUES(?,?,?,?,?,?)')
      .bind(id, link.client_id, now, name, WAIVER_VERSION, waiverText()),
    db
      .prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)')
      .bind(crypto.randomUUID(), now, 'client', 'client.waiver', link.client_id),
  ]);
  return { id };
}

export type WaiverRow = { id: string; signed_at: number; signed_name: string; version: string };

/** Latest signature for a client, for the client page and the studio. */
export async function latestWaiver(db: D1Database, clientId: string) {
  return db
    .prepare('SELECT id,signed_at,signed_name,version FROM studio_client_waivers WHERE client_id=? ORDER BY signed_at DESC LIMIT 1')
    .bind(clientId)
    .first<WaiverRow>();
}
