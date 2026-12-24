// Fixes made so Bianca can run the studio from her phone.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { initializeDatabase } from "../src/lib/db-schema.ts";
import { initializeStudio } from "../src/lib/studio-schema.ts";
import { monthAvailability, saveTimedRequest } from "../src/lib/booking-availability.ts";
import { saveStudioCommand, studioSnapshot } from "../src/lib/studio-store.ts";
import { parseStudioCommand } from "../src/lib/studio-validation.ts";
import { starterServices } from "../src/lib/studio-services.ts";

async function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  const prepare = (s, p = []) => ({
    bind: (...v) => prepare(s, v),
    all: async () => ({ results: sql.prepare(s).all(...p) }),
    first: async () => sql.prepare(s).get(...p) || null,
    run: async () => ({ meta: sql.prepare(s).run(...p) }),
  });
  const db = {
    prepare,
    batch: async (stmts) => {
      sql.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sql.exec("COMMIT");
        return out;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  await initializeDatabase(db);
  await initializeStudio(db);
  return { sql, db, save: (raw) => saveStudioCommand(parseStudioCommand(raw), db, "test-staff") };
}
const NOW = Date.parse("2026-12-24T15:00Z");

test("days off close every day online, including across the clock change, and can be removed", async () => {
  const { db, save } = await database();
  const block = await save({ action: "block.save", date: "2026-12-28", until: "2027-01-01", label: "" });
  const times = async (month, date) => (await monthAvailability(db, month, NOW)).days.find((d) => d.date === date).times.length;
  for (const d of ["2026-12-28", "2026-12-31"]) assert.equal(await times("2026-12", d), 0, d);
  assert.equal(await times("2027-01", "2027-01-01"), 0);
  assert.equal(await times("2027-01", "2027-01-04"), 4);
  const snap = await studioSnapshot(db, "2026-12-28");
  assert.equal(snap.blocks[0].label, "Day off");
  assert.equal((await studioSnapshot(db, "2027-01-01")).blocks.length, 1, "shows in both months");
  await save({ action: "record.archive", entity: "block", id: block.id, version: block.version });
  assert.equal(await times("2026-12", "2026-12-28"), 4);
  const spring = parseStudioCommand({ action: "block.save", date: "2027-03-13", until: "2027-03-14" });
  assert.equal(spring.end - spring.start, 47 * 3600000);
});

test("days off refuse a booked or requested day and a backwards or huge range", async () => {
  const { db, save } = await database();
  await saveTimedRequest(db, { name: "Made Up", phone: "+14165550101", contactMethod: "text", notes: "", leadSource: "direct", preferredDate: "2027-01-05", preferredTime: "10:00" }, NOW);
  await assert.rejects(save({ action: "block.save", date: "2027-01-04", until: "2027-01-08" }), /unavailable/);
  assert.throws(() => parseStudioCommand({ action: "block.save", date: "2027-01-08", until: "2027-01-04" }), /on or after/);
  assert.throws(() => parseStudioCommand({ action: "block.save", date: "2027-01-08", until: "2027-12-04" }), /60 days/);
});

test("website prices fill an empty menu once and never overwrite Bianca's own price", async () => {
  const { sql, save } = await database();
  const own = starterServices[0].name;
  await save({ action: "service.save", name: own, price: "99", duration: "50", active: true });
  sql.prepare("INSERT INTO studio_services(id,version,name,category,price_cents,duration,active) VALUES('x',1,?,'Online requests',NULL,120,0)").run(starterServices[1].name);
  await save({ action: "services.starter" });
  await save({ action: "services.starter" });
  const rows = sql.prepare("SELECT name,price_cents,duration,active FROM studio_services").all();
  assert.equal(rows.length, starterServices.length);
  assert.ok(rows.every((r) => r.active === 1 && r.duration >= 30 && r.duration <= 120));
  assert.equal(rows.find((r) => r.name === own).price_cents, 9900);
  assert.equal(rows.find((r) => r.name === starterServices[1].name).price_cents, starterServices[1].priceCents);
});

test("a mistyped payment can be removed, and every client is in the picker while the list is searched", async () => {
  const { sql, db, save } = await database();
  const client = await save({ action: "client.save", name: "Made Up", phone: "4165550123" });
  await save({ action: "client.save", name: "Someone Else", phone: "4165550124" });
  const service = await save({ action: "service.save", name: "Gel", price: "60", duration: "60", active: true });
  const visit = await save({ action: "appointment.save", clientId: client.id, serviceId: service.id, date: "2027-01-06", time: "10:00" });
  const paid = await save({ action: "payment.record", appointmentId: visit.id, amountCents: 60000, method: "cash" });
  let snap = await studioSnapshot(db, "2027-01-06", "someone");
  assert.equal(snap.clients.length, 1);
  assert.equal(snap.clientChoices.length, 2);
  assert.ok(snap.payments.some((p) => p.id === paid.id), "shown with its visit even when paid in another month");
  await save({ action: "payment.remove", id: paid.id, version: 1 });
  snap = await studioSnapshot(db, "2027-01-06");
  assert.equal(snap.appointments[0].paid_cents, 0);
  assert.equal(sql.prepare("SELECT action FROM studio_activity WHERE record_id=? ORDER BY created_at DESC,rowid DESC").get(paid.id).action, "payment.remove");
  await assert.rejects(save({ action: "payment.remove", id: paid.id, version: 1 }), /changed or is unavailable/);
});

test("the studio app shows a no-signal screen, passes sign-in redirects through and stores nothing", async () => {
  const code = readFileSync(new URL("../public/studio-sw.js", import.meta.url), "utf8");
  assert.doesNotMatch(code, /caches\./);
  const handlers = {};
  let answer;
  vm.runInNewContext(code, { self: { addEventListener: (n, f) => (handlers[n] = f), skipWaiting() {}, clients: { claim() {} } }, fetch: () => answer(), Response });
  const visit = async (mode) => {
    let reply;
    handlers.fetch({ request: { mode }, respondWith: (r) => (reply = r) });
    return reply;
  };
  assert.equal(await visit("cors"), undefined, "studio data requests are left alone");
  const redirect = { type: "opaqueredirect" };
  answer = async () => redirect;
  assert.equal(await visit("navigate"), redirect);
  answer = async () => { throw new TypeError("offline"); };
  assert.match(await (await visit("navigate")).text(), /No signal/);
  const manifest = JSON.parse(readFileSync(new URL("../public/studio.webmanifest", import.meta.url), "utf8"));
  assert.equal(manifest.start_url, "/admin");
  assert.equal(manifest.display, "standalone");
});
