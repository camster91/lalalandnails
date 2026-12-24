// One tap fills an empty service menu from the website's price list, so Bianca can book clients herself.
import { bookingPackages } from './booking-options.ts';

/** Online requests are two-hour blocks, so that is the length unless the website gives a shorter one. */
const minutes = (duration?: string) => Number(duration?.match(/(\d+) minutes$/)?.[1] ?? 120);

export const starterServices = bookingPackages.map((p) => ({
  name: p.name,
  description: p.description,
  priceCents: p.price * 100,
  duration: minutes('duration' in p ? p.duration : undefined),
}));

/** Safe to run twice: a service that is already on the menu is left as Bianca set it. */
export async function addStarterServices(db: D1Database, actor: string, now = Date.now()) {
  const id = crypto.randomUUID();
  await db.batch([
    ...starterServices.flatMap((s) => [
      // Confirming an online request can leave a hidden copy of the same service. Turn that one on instead of adding another.
      db
        .prepare("UPDATE studio_services SET version=MAX(?,version+1),category='Manicure',description=?,price_cents=?,duration=?,active=1 WHERE name=? AND category='Online requests' AND active=0 AND archived_at IS NULL")
        .bind(now, s.description, s.priceCents, s.duration, s.name),
      db
        .prepare("INSERT INTO studio_services(id,version,name,category,description,price_cents,duration,buffer,active) SELECT ?,?,?,'Manicure',?,?,?,0,1 WHERE NOT EXISTS(SELECT 1 FROM studio_services WHERE name=? AND archived_at IS NULL)")
        .bind(crypto.randomUUID(), now, s.name, s.description, s.priceCents, s.duration, s.name),
    ]),
    db.prepare('INSERT INTO studio_activity(id,created_at,actor,action,record_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), now, actor, 'services.starter', id),
  ]);
  return { id, version: now };
}
