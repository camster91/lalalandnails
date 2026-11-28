export async function enrolReturningClient(db:D1Database, clientId:string, email:string, actor:string) {
  // Both bindings are unique. An existing account conflict rolls back the exemption and audit event.
  const client=await db.prepare("SELECT lower(trim(email)) AS email FROM studio_clients WHERE id=? AND archived_at IS NULL").bind(clientId).first<{email:string|null}>();
  if(!client?.email || client.email!==email)throw new Error('Check the saved client email before granting access.');
  const now=Date.now();
  await db.batch([
    db.prepare(`INSERT INTO portal_identities(email,client_id)
      SELECT ?,id FROM studio_clients WHERE id=? AND lower(trim(email))=? AND archived_at IS NULL
      ON CONFLICT(email) DO UPDATE SET client_id=excluded.client_id
      WHERE portal_identities.client_id=excluded.client_id`).bind(email,clientId,email),
    db.prepare(`INSERT INTO client_waivers(client_id,status,recorded_at,recorded_by)
      SELECT client_id,'exempt',?,? FROM portal_identities WHERE email=? AND client_id=?
      ON CONFLICT(client_id) DO NOTHING`).bind(now,actor,email,clientId),
    db.prepare(`INSERT INTO studio_activity(id,created_at,actor,action,record_id)
      SELECT ?,?,?,'portal.enrol',client_id FROM portal_identities WHERE email=? AND client_id=?`)
      .bind(crypto.randomUUID(),now,actor,email,clientId),
  ]);
  const linked=await db.prepare('SELECT client_id FROM portal_identities WHERE email=?').bind(email).first<{client_id:string}>();
  if(linked?.client_id!==clientId)throw new Error('This email already belongs to another account. Review both records.');
}
