import { normalizePhone } from './phone.ts';
import { StudioError } from './studio-validation.ts';

/** Automatic texts through Twilio. Off until staff save the Twilio details in Studio settings. */
export type TextEnv = {
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;
  STUDIO_ALERT_PHONE?: string;
};
export type SendText = (to: string, body: string) => Promise<void>;

export function textSender(env: TextEnv, fetcher: typeof fetch = fetch): SendText | null {
  const sid = env.TWILIO_ACCOUNT_SID?.trim();
  const token = env.TWILIO_AUTH_TOKEN?.trim();
  const from = env.TWILIO_FROM?.trim();
  if (!sid || !token || !from) return null;
  return async (to, body) => {
    const res = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        authorization: 'Basic ' + btoa(`${sid}:${token}`),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
    });
    if (!res.ok) throw new Error(`text_failed_${res.status}`);
  };
}

const zone = 'America/Toronto';
export const dayLabel = (at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' }).format(at);
export const timeLabel = (at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(at);
const stop = (s: string) => (s.endsWith('.') ? s : `${s}.`);
const firstName = (name: string) => name.trim().split(/\s+/)[0] || 'there';

export const bookedText = (name: string, at: number, link: string) =>
  `Hi ${firstName(name)}, you're booked at La La Land Nails on ${dayLabel(at)} at ${stop(timeLabel(at))} See you then!${link ? ` Your visit details and a quick form: ${link}` : ''}`;
export const reminderText = (name: string, at: number) =>
  `Hi ${firstName(name)}, see you tomorrow at ${timeLabel(at)} at La La Land Nails. If you need to change it, just let Bianca know.`;

export const textSchema = [
  // One row per appointment and kind, so a text never goes out twice.
  `CREATE TABLE IF NOT EXISTS studio_texts (appointment_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('booked','reminder')), sent_at INTEGER NOT NULL, PRIMARY KEY(appointment_id, kind))`,
  // Private studio settings. Not part of the studio export and never sent to the browser.
  `CREATE TABLE IF NOT EXISTS studio_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
];

const keys = { TWILIO_ACCOUNT_SID: 'twilio_sid', TWILIO_AUTH_TOKEN: 'twilio_token', TWILIO_FROM: 'twilio_from', STUDIO_ALERT_PHONE: 'text_alert_phone' } as const;

/** Reads the saved Twilio details. Returns nothing (texts off) if they can't be read. */
export async function textEnv(db: D1Database): Promise<TextEnv> {
  try {
    const rows = await db.prepare(`SELECT key,value FROM studio_settings WHERE key IN (${Object.values(keys).map(() => '?').join(',')})`).bind(...Object.values(keys)).all<{ key: string; value: string }>();
    const saved = new Map(rows.results.map((r) => [r.key, r.value]));
    return Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, saved.get(key)])) as TextEnv;
  } catch {
    return {};
  }
}

/** What the settings screen may show. The auth token never leaves the server. */
export async function textSettingsView(db: D1Database) {
  const e = await textEnv(db);
  const sid = e.TWILIO_ACCOUNT_SID ?? '';
  return {
    on: Boolean(textSender(e)),
    sid: sid ? `${sid.slice(0, 2)}…${sid.slice(-4)}` : '',
    hasToken: Boolean(e.TWILIO_AUTH_TOKEN),
    from: e.TWILIO_FROM ?? '',
    alertPhone: e.STUDIO_ALERT_PHONE ?? '',
  };
}

function put(db: D1Database, key: string, value: string, now: number) {
  return db.prepare('INSERT INTO studio_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key, value, now);
}
const audit = (db: D1Database, actor: string, action: string, now: number) =>
  db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), now, actor, action, 'texts');

/** Saves the Twilio details. A blank auth token keeps the one already saved. */
export async function saveTextSettings(db: D1Database, raw: Record<string, unknown>, actor: string, now = Date.now()) {
  const current = await textEnv(db);
  const sid = String(raw.sid ?? '').trim();
  const token = String(raw.token ?? '').trim();
  const from = normalizePhone(String(raw.from ?? ''));
  const alertText = String(raw.alertPhone ?? '').trim();
  const alert = alertText ? normalizePhone(alertText) : '';
  const keepSid = !sid && current.TWILIO_ACCOUNT_SID;
  if (!keepSid && !/^AC[0-9a-fA-F]{32}$/.test(sid)) throw new StudioError('Enter the Account SID from your Twilio console. It starts with AC.');
  if (!token && !current.TWILIO_AUTH_TOKEN) throw new StudioError('Enter the auth token from your Twilio console.');
  if (token && !/^[0-9a-fA-F]{32}$/.test(token)) throw new StudioError('That auth token doesn\'t look right. Copy it again from your Twilio console.');
  if (!from) throw new StudioError('Enter your Twilio phone number, like 416 555 0123.');
  if (alert === null) throw new StudioError('Enter a Canadian or US mobile number for new request alerts, or leave it blank.');
  const statements = [put(db, keys.TWILIO_FROM, from, now), audit(db, actor, 'texts.save', now)];
  if (!keepSid) statements.push(put(db, keys.TWILIO_ACCOUNT_SID, sid, now));
  if (token) statements.push(put(db, keys.TWILIO_AUTH_TOKEN, token, now));
  statements.push(alert ? put(db, keys.STUDIO_ALERT_PHONE, alert, now) : db.prepare('DELETE FROM studio_settings WHERE key=?').bind(keys.STUDIO_ALERT_PHONE));
  await db.batch(statements);
}

/** Turns texts off by removing every saved Twilio detail. */
export async function turnOffTexts(db: D1Database, actor: string, now = Date.now()) {
  await db.batch([
    db.prepare(`DELETE FROM studio_settings WHERE key IN (${Object.values(keys).map(() => '?').join(',')})`).bind(...Object.values(keys)),
    audit(db, actor, 'texts.off', now),
  ]);
}

/** Sends one test text so staff can see the details work. */
export async function sendTestText(db: D1Database, to: unknown, fetcher: typeof fetch = fetch) {
  const send = textSender(await textEnv(db), fetcher);
  if (!send) throw new StudioError('Save your Twilio details first.');
  const number = normalizePhone(String(to ?? ''));
  if (!number) throw new StudioError('Enter a Canadian or US mobile number for the test.');
  try {
    await send(number, 'Test text from your La La Land Nails studio. Texts are working.');
  } catch {
    throw new StudioError('Twilio didn\'t send it. Check the Account SID, auth token and phone number, then try again.', 502);
  }
}

async function claim(db: D1Database, appointmentId: string, kind: 'booked' | 'reminder', now: number) {
  const r = await db.prepare('INSERT OR IGNORE INTO studio_texts(appointment_id,kind,sent_at) VALUES(?,?,?)').bind(appointmentId, kind, now).run();
  return Boolean(r.meta.changes);
}
async function release(db: D1Database, appointmentId: string, kind: 'booked' | 'reminder') {
  await db.prepare('DELETE FROM studio_texts WHERE appointment_id=? AND kind=?').bind(appointmentId, kind).run();
}

/** Texts the client that their booking is confirmed. Returns true only when the text went out. */
export async function textBooked(db: D1Database, send: SendText, appointmentId: string, link: (clientId: string) => Promise<string>, now = Date.now()) {
  const a = await db
    .prepare("SELECT a.id,a.client_id,a.start_at,c.name,c.phone FROM studio_appointments a JOIN studio_clients c ON c.id=a.client_id WHERE a.id=? AND a.status='confirmed'")
    .bind(appointmentId)
    .first<{ id: string; client_id: string; start_at: number; name: string; phone: string | null }>();
  if (!a?.phone || a.start_at <= now) return false;
  if (!(await claim(db, a.id, 'booked', now))) return false;
  try {
    await send(a.phone, bookedText(a.name, a.start_at, await link(a.client_id).catch(() => '')));
    return true;
  } catch (error) {
    await release(db, a.id, 'booked');
    console.error('text_booked_failed', { appointmentId: a.id, error: error instanceof Error ? error.message : 'unknown' });
    return false;
  }
}

/** Evening run: texts everyone booked for tomorrow (Toronto) once. */
export async function textReminders(db: D1Database, send: SendText, now = Date.now()) {
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now + 86400000);
  const due = await db
    .prepare("SELECT a.id,a.start_at,c.name,c.phone FROM studio_appointments a JOIN studio_clients c ON c.id=a.client_id WHERE a.local_date=? AND a.status='confirmed' AND a.start_at>? AND c.phone IS NOT NULL AND NOT EXISTS(SELECT 1 FROM studio_texts t WHERE t.appointment_id=a.id AND t.kind='reminder') ORDER BY a.start_at")
    .bind(tomorrow, now)
    .all<{ id: string; start_at: number; name: string; phone: string }>();
  let sent = 0;
  for (const a of due.results) {
    if (!(await claim(db, a.id, 'reminder', now))) continue;
    try {
      await send(a.phone, reminderText(a.name, a.start_at));
      sent++;
    } catch (error) {
      await release(db, a.id, 'reminder');
      console.error('text_reminder_failed', { appointmentId: a.id, error: error instanceof Error ? error.message : 'unknown' });
    }
  }
  return sent;
}
