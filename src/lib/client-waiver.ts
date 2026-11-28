export const waiverSchema = `CREATE TABLE IF NOT EXISTS client_waivers (
  client_id TEXT PRIMARY KEY REFERENCES studio_clients(id),
  status TEXT NOT NULL CHECK(status IN ('signed','exempt')),
  recorded_at INTEGER NOT NULL,
  recorded_by TEXT NOT NULL,
  version TEXT,
  wording TEXT,
  signer TEXT,
  CHECK ((status='signed' AND length(trim(version))>0 AND version IS NOT NULL
    AND wording IS NOT NULL AND length(trim(wording))>0 AND signer IS NOT NULL AND length(trim(signer))>0)
    OR (status='exempt' AND version IS NULL AND wording IS NULL AND signer IS NULL))
)`;

export async function clientWaiverStatus(db: D1Database, clientId: string) {
  const record = await db.prepare(
    'SELECT status, recorded_at FROM client_waivers WHERE client_id=?'
  ).bind(clientId).first<{status:'signed'|'exempt'; recorded_at:number}>();
  if (record) return record.status;
  const completed = await db.prepare(
    "SELECT 1 FROM studio_appointments WHERE client_id=? AND status='completed' LIMIT 1"
  ).bind(clientId).first();
  return completed ? 'returning' : 'required';
}
