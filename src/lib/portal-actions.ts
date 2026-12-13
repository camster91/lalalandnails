// Server-side actions behind the client pages: email sign-in and change/cancel asks.
import { env, waitUntil } from 'cloudflare:workers';
import { getD1 } from './db';
import { allowSignIn, saveClientAsk, signInLink } from './client-portal';
import { cleanEmail, emailSettings, mailer, signInMail, clientMail } from './emails';
import { dayLabel, textEnv, textSender, timeLabel } from './texts';
import { StudioError } from './studio-validation';

export type SignInResult = 'sent' | 'off';

/** Emails a sign-in link if the address belongs to a client. Says the same thing either way. */
export async function emailSignIn(request: Request, data: FormData, origin: string): Promise<SignInResult> {
  const db = getD1();
  const email = cleanEmail(data.get('email'));
  if (!email) throw new StudioError('Enter the email address you booked with.');
  const send = mailer(await emailSettings(db), env.BOOKING_EMAIL);
  if (!send) return 'off';
  const address = request.headers.get('CF-Connecting-IP') || (import.meta.env.DEV ? 'local-preview' : '');
  if (!address || !(await allowSignIn(db, address))) throw new StudioError('Too many tries today. Please text Bianca for your link.', 429);
  // Answer straight away either way, so the reply never shows whether the address is on file.
  waitUntil(
    (async () => {
      const link = await signInLink(db, email);
      if (link) await send(signInMail(email, link.name, `${origin}/my/${link.token}`));
    })().catch(() => console.error('signin_email_failed')),
  );
  return 'sent';
}

/** Saves a change or cancel ask and lets Bianca know by email, and by text when texts are on. */
export async function askBianca(token: string, data: FormData) {
  const db = getD1();
  const ask = await saveClientAsk(db, token, data);
  const what = ask.kind === 'cancel' ? 'cancel' : 'change';
  const line = `${ask.name} asked to ${what} their visit on ${dayLabel(ask.startAt)} at ${timeLabel(ask.startAt)} (${ask.service}).`;
  try {
    if (env.BOOKING_EMAIL)
      await env.BOOKING_EMAIL.send({
        ...clientMail('bianca@ashbi.ca', `${ask.name} asked to ${what} a visit`, `Asked to ${what}`, [line, ...(ask.note ? [`Their note: ${ask.note}`] : []), 'Nothing has changed yet. Open the studio to handle it.'], {
          label: 'Open the studio',
          href: 'https://lalalandnails.ca/admin',
        }),
        from: { email: 'requests@lalalandnails.ca', name: 'La La Land Nail Hub' },
      });
  } catch {
    console.error('ask_email_failed', { askId: ask.id });
  }
  try {
    const saved = await textEnv(db);
    const text = textSender(saved);
    if (text && saved.STUDIO_ALERT_PHONE) await text(saved.STUDIO_ALERT_PHONE, `${line} Handle it at https://lalalandnails.ca/admin`);
  } catch {
    console.error('ask_text_failed', { askId: ask.id });
  }
}
