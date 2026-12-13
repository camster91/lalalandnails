import { handle } from '@astrojs/cloudflare/handler';
import { getD1 } from './lib/db';
import { studioReady } from './lib/studio-db';
import { textEnv, textReminders, textSender } from './lib/texts';

export default {
  fetch: handle,
  // Runs each evening (see wrangler.jsonc). Does nothing until Twilio is saved in Studio settings.
  async scheduled(_controller, _env, ctx) {
    ctx.waitUntil(
      studioReady().then(async () => {
        const text = textSender(await textEnv(getD1()));
        if (text) await textReminders(getD1(), text);
      }),
    );
  },
} satisfies ExportedHandler<Cloudflare.Env>;
