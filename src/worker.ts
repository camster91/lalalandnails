import { handle } from '@astrojs/cloudflare/handler';
import { getD1 } from './lib/db';
import { studioReady } from './lib/studio-db';
import { textEnv, textReminders, textSender } from './lib/texts';
import { emailReminders, emailSettings, mailer } from './lib/emails';

export default {
  fetch: handle,
  // Runs each evening (see wrangler.jsonc). Texts and emails each do nothing until switched on in Studio settings.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      studioReady().then(async () => {
        const db = getD1();
        const text = textSender(await textEnv(db));
        if (text) await textReminders(db, text).catch((e) => console.error('text_reminders_failed', String(e)));
        const mail = mailer(await emailSettings(db), env.BOOKING_EMAIL);
        if (mail) await emailReminders(db, mail).catch((e) => console.error('email_reminders_failed', String(e)));
      }),
    );
  },
} satisfies ExportedHandler<Cloudflare.Env>;
