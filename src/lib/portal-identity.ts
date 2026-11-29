// An identity is linked explicitly. Never claim a historical CRM profile by a contact match.
export const identitySchema = [
  "CREATE TABLE IF NOT EXISTS portal_requests(request_id TEXT PRIMARY KEY REFERENCES booking_requests(id),client_id TEXT NOT NULL REFERENCES studio_clients(id))",
  `CREATE TABLE IF NOT EXISTS portal_identities(email TEXT PRIMARY KEY, client_id TEXT NOT NULL UNIQUE REFERENCES studio_clients(id))`,
  `CREATE TABLE IF NOT EXISTS portal_challenges(id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL, link_hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS portal_sessions(digest TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES studio_clients(id), expires INTEGER NOT NULL)`,
  'CREATE TABLE IF NOT EXISTS portal_rate(bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL)',
];
export async function digest(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
}
export async function issueChallenge(db: D1Database, email: string, address: string, secret: string, now=Date.now()) {
  const window = Math.floor(now / 600000);
  const counters = await Promise.all([email,address].map((value,i) => digest([secret,i,value,window].join('|'))));
  const results = await db.batch<{count:number}>(counters.map(key => db.prepare(
    'INSERT INTO portal_rate VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 RETURNING count'
  ).bind(key,(window+1)*600000)));
  if(results[0].results[0].count>3 || results[1].results[0].count>10) return null;
  const id = crypto.randomUUID(), link = crypto.randomUUID();
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6,'0');
  await db.batch([
    db.prepare('DELETE FROM portal_rate WHERE expires<=?').bind(now),
    db.prepare('DELETE FROM portal_sessions WHERE expires<=?').bind(now),
    db.prepare('DELETE FROM portal_challenges WHERE expires<=?').bind(now),
    db.prepare('INSERT INTO portal_challenges(id,email,code_hash,link_hash,expires) VALUES(?,?,?,?,?)')
      .bind(id,email,await digest(secret+id+code),await digest(secret+id+link),now+600000),
  ]);
  return {id,link,code};
}
export async function redeem(db:D1Database,id:string,proof:string,secret:string,trusted:boolean,now=Date.now()) {
  const hash=await digest(secret+id+proof);
  const result=await db.batch<{email:string}>([
    db.prepare('UPDATE portal_challenges SET attempts=attempts+1 WHERE id=? AND attempts<6').bind(id),
    db.prepare("DELETE FROM portal_challenges WHERE email NOT LIKE 'bind:%' AND id=? AND expires>? AND attempts<=5 AND (code_hash=? OR link_hash=?) RETURNING email").bind(id,now,hash,hash),
  ]);
  const email=result[1].results[0]?.email;
  if(!email)return null;
  const newId=crypto.randomUUID(), token=crypto.randomUUID()+crypto.randomUUID();
  const maxAge=trusted?90*86400:3600;
  await db.batch([
    db.prepare("INSERT INTO studio_clients(id,version,created_at,name) SELECT ?,1,?,'New portal client' WHERE NOT EXISTS(SELECT 1 FROM portal_identities WHERE email=?)").bind(newId,now,email),
    db.prepare('INSERT OR IGNORE INTO portal_identities(email,client_id) VALUES(?,?)').bind(email,newId),
    db.prepare('INSERT INTO portal_sessions SELECT ?,client_id,? FROM portal_identities WHERE email=?').bind(await digest(token),now+maxAge*1000,email),
  ]);
  return {token,maxAge};
}
export async function sessionClient(db:D1Database,token:string,now=Date.now()){
  if(!token)return null;
  return (await db.prepare('SELECT client_id FROM portal_sessions WHERE digest=? AND expires>?').bind(await digest(token),now).first<{client_id:string}>())?.client_id ?? null;
}

export async function revokeClientSessions(db:D1Database,client:string){
  await db.prepare('DELETE FROM portal_sessions WHERE client_id=?').bind(client).run();
}
