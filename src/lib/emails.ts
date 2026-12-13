import { StudioError } from './studio-validation.ts';
import { dayLabel, timeLabel } from './texts.ts';

/**
 * Client emails through the site's own Cloudflare email binding. No keys.
 * Off until staff switch them on in Studio settings.
 */
export type Mail = { from: { email: string; name: string }; to: string; subject: string; text: string; html: string; replyTo?: string };
export type SendMail = (mail: Mail) => Promise<void>;
export type EmailSettings = { on: boolean; replyTo: string };

export const SITE = 'https://lalalandnails.ca';
const FROM = { email: 'bookings@lalalandnails.ca', name: 'La La Land Nail Hub' };

export const emailSchema = [
  // One row per record and kind, so an email never goes out twice.
  `CREATE TABLE IF NOT EXISTS studio_emails (ref_id TEXT NOT NULL, kind TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY(ref_id, kind))`,
];

const emailPattern = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
/** A tidy email address, or null if it doesn't look like one. Blank gives ''. */
export function cleanEmail(value: unknown): string | null {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  return text.length <= 120 && emailPattern.test(text) ? text : null;
}

const keys = { on: 'email_on', replyTo: 'email_reply_to' } as const;

export async function emailSettings(db: D1Database): Promise<EmailSettings> {
  try {
    const rows = await db.prepare('SELECT key,value FROM studio_settings WHERE key IN (?,?)').bind(keys.on, keys.replyTo).all<{ key: string; value: string }>();
    const saved = new Map(rows.results.map((r) => [r.key, r.value]));
    return { on: saved.get(keys.on) === '1', replyTo: saved.get(keys.replyTo) ?? '' };
  } catch {
    return { on: false, replyTo: '' };
  }
}

const put = (db: D1Database, key: string, value: string, now: number) =>
  db.prepare('INSERT INTO studio_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key, value, now);
const audit = (db: D1Database, actor: string, action: string, recordId: string, now: number) =>
  db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), now, actor, action, recordId);

/** Turns client emails on or off. Replies go to the saved address. */
export async function saveEmailSettings(db: D1Database, raw: Record<string, unknown>, actor: string, now = Date.now()) {
  const on = raw.on === true || raw.on === 'yes' || raw.on === 'on';
  const replyTo = cleanEmail(raw.replyTo);
  if (replyTo === null) throw new StudioError('Enter the email address client replies should go to.');
  if (on && !replyTo) throw new StudioError('Enter the email address client replies should go to.');
  await db.batch([
    put(db, keys.on, on ? '1' : '0', now),
    replyTo ? put(db, keys.replyTo, replyTo, now) : db.prepare('DELETE FROM studio_settings WHERE key=?').bind(keys.replyTo),
    audit(db, actor, on ? 'emails.on' : 'emails.off', 'emails', now),
  ]);
}

/** Returns a sender only when emails are on. */
export function mailer(settings: EmailSettings, binding: { send: (m: Mail) => Promise<unknown> } | undefined): SendMail | null {
  if (!settings.on || !binding) return null;
  return async (mail) => {
    await binding.send({ ...mail, ...(settings.replyTo ? { replyTo: settings.replyTo } : {}) });
  };
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || 'there';
const when = (at: number) => `${dayLabel(at)} at ${timeLabel(at)}`;
const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A short, plain email: greeting, a few lines, an optional button. */
export function clientMail(to: string, subject: string, heading: string, lines: string[], button?: { label: string; href: string }): Mail {
  const text = [...lines, ...(button ? ['', `${button.label}: ${button.href}`] : []), '', 'La La Land Nail Hub', SITE].join('\n');
  const body = lines.map((l) => (l ? `<p style="margin:0 0 12px">${escape(l)}</p>` : '')).join('');
  const action = button
    ? `<p style="margin:24px 0"><a href="${escape(button.href)}" style="display:inline-block;padding:14px 22px;background:#380909;color:#fffaf6;border-radius:24px;text-decoration:none;font-weight:bold">${escape(button.label)}</a></p>`
    : '';
  const html = `<div style="background:#fffaf6;padding:16px;color:#380909;font:16px/1.5 Arial,sans-serif"><div style="max-width:560px;margin:auto"><div style="background:#380909;padding:24px;color:#ffd1df"><img src="${SITE}/brand/nail-hub-lockup.webp" width="110" alt="La La Land" style="display:block"><h1 style="margin:12px 0 0;font:28px Georgia,serif;color:#fffaf6">${escape(heading)}</h1></div><div style="padding:24px 12px">${body}${action}<p style="margin:24px 0 0;color:#6f5555;font-size:14px">La La Land Nail Hub · Scarborough · <a href="${SITE}" style="color:#6f5555">lalalandnails.ca</a></p></div></div></div>`;
  return { from: FROM, to, subject, text, html };
}

const portal = `${SITE}/my`;

export const requestReceivedMail = (to: string, name: string, at: number, service: string) =>
  clientMail(to, 'We got your booking request', 'Request received', [
    `Hi ${firstName(name)},`,
    `Thanks for your request for ${service} on ${when(at)} (Toronto time). That time is held while Bianca reviews it.`,
    `It isn't booked yet. Bianca will get back to you to agree the details, then you'll get a confirmation.`,
  ]);

export const confirmedMail = (to: string, name: string, at: number, service: string, link: string) =>
  clientMail(to, `You're booked: ${when(at)}`, "You're booked", [
    `Hi ${firstName(name)},`,
    `You're booked at La La Land Nail Hub on ${when(at)} for ${service}.`,
    'Your private page has your visit details and a quick form to fill in before you come.',
  ], { label: 'See your visit', href: link || portal });

export const changedMail = (to: string, name: string, at: number, service: string) =>
  clientMail(to, `Your visit moved to ${when(at)}`, 'Your visit has changed', [
    `Hi ${firstName(name)},`,
    `Your visit is now on ${when(at)} for ${service}.`,
    "If that doesn't work for you, just reply to this email.",
  ], { label: 'See your visits', href: portal });

export const cancelledMail = (to: string, name: string, at: number) =>
  clientMail(to, `Your visit on ${dayLabel(at)} is cancelled`, 'Your visit is cancelled', [
    `Hi ${firstName(name)},`,
    `Your visit on ${when(at)} is cancelled.`,
    "Whenever you're ready, you can request a new time online.",
  ], { label: 'Request a new time', href: `${SITE}/#booking` });

export const reminderMail = (to: string, name: string, at: number, service: string) =>
  clientMail(to, `See you tomorrow at ${timeLabel(at)}`, 'See you tomorrow', [
    `Hi ${firstName(name)},`,
    `Just a reminder that your visit is tomorrow, ${when(at)}, for ${service}.`,
    'If you need to change it, ask on your page or reply to this email.',
  ], { label: 'See your visit', href: portal });

export const signInMail = (to: string, name: string, link: string) =>
  clientMail(to, 'Your La La Land link', 'Your private page', [
    `Hi ${firstName(name)},`,
    'Here is your link to see your visits and ask for a change. It works for 7 days.',
    "If you didn't ask for this, you can ignore this email.",
  ], { label: 'Open my page', href: link });

export async function sendTestEmail(send: SendMail | null, to: unknown) {
  if (!send) throw new StudioError('Turn on emails and save first.');
  const address = cleanEmail(to);
  if (!address) throw new StudioError('Enter an email address for the test.');
  try {
    await send(clientMail(address, 'Test email from La La Land Nail Hub', 'Emails are working', ['This is a test email from your studio.']));
  } catch {
    throw new StudioError("The email didn't send. lalalandnails.ca may not be set up for sending in Cloudflare yet.", 502);
  }
}

async function claim(db: D1Database, refId: string, kind: string, now: number) {
  const r = await db.prepare('INSERT OR IGNORE INTO studio_emails(ref_id,kind,sent_at) VALUES(?,?,?)').bind(refId, kind, now).run();
  return Boolean(r.meta.changes);
}
const release = (db: D1Database, refId: string, kind: string) =>
  db.prepare('DELETE FROM studio_emails WHERE ref_id=? AND kind=?').bind(refId, kind).run();

/** Sends one email once for a record. Returns true only when it went out. */
export async function sendOnce(db: D1Database, send: SendMail, refId: string, kind: string, mail: Mail, now = Date.now()) {
  if (!(await claim(db, refId, kind, now))) return false;
  try {
    await send(mail);
    return true;
  } catch (error) {
    await release(db, refId, kind);
    console.error('email_failed', { refId, kind, error: error instanceof Error ? error.message : 'unknown' });
    return false;
  }
}

type Visit = { id: string; client_id: string; start_at: number; status: string; service_name: string; name: string; email: string | null };
const visit = (db: D1Database, id: string) =>
  db
    .prepare('SELECT a.id,a.client_id,a.start_at,a.status,a.service_name,c.name,c.email FROM studio_appointments a JOIN studio_clients c ON c.id=a.client_id WHERE a.id=?')
    .bind(id)
    .first<Visit>();

/**
 * Emails the client about a change Bianca just saved.
 * booked: newly confirmed. changed: new date or time. cancelled: cancelled by the studio.
 */
export async function emailVisit(
  db: D1Database,
  send: SendMail,
  appointmentId: string,
  kind: 'booked' | 'changed' | 'cancelled',
  link = '',
  now = Date.now(),
) {
  const a = await visit(db, appointmentId);
  if (!a?.email || a.start_at <= now) return false;
  if (kind === 'cancelled') {
    if (a.status !== 'cancelled') return false;
    return sendOnce(db, send, a.id, 'cancelled', cancelledMail(a.email, a.name, a.start_at), now);
  }
  if (a.status !== 'confirmed') return false;
  if (kind === 'booked') return sendOnce(db, send, a.id, 'booked', confirmedMail(a.email, a.name, a.start_at, a.service_name, link), now);
  return sendOnce(db, send, a.id, `changed:${a.start_at}`, changedMail(a.email, a.name, a.start_at, a.service_name), now);
}

/** Evening run: emails everyone booked for tomorrow (Toronto) once. */
export async function emailReminders(db: D1Database, send: SendMail, now = Date.now()) {
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now + 86400000);
  const due = await db
    .prepare("SELECT a.id,a.start_at,a.service_name,c.name,c.email FROM studio_appointments a JOIN studio_clients c ON c.id=a.client_id WHERE a.local_date=? AND a.status='confirmed' AND a.start_at>? AND c.email IS NOT NULL AND c.email!='' AND NOT EXISTS(SELECT 1 FROM studio_emails e WHERE e.ref_id=a.id AND e.kind='reminder') ORDER BY a.start_at")
    .bind(tomorrow, now)
    .all<{ id: string; start_at: number; service_name: string; name: string; email: string }>();
  let sent = 0;
  for (const a of due.results) if (await sendOnce(db, send, a.id, 'reminder', reminderMail(a.email, a.name, a.start_at, a.service_name), now)) sent++;
  return sent;
}
