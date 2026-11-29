// Generate an isolated deploy target from the successful Astro build.
// Run the regular build first. Configure pilot secrets on this Worker separately.
import {readFile,writeFile} from 'node:fs/promises';
const file=new URL('../dist/server/',import.meta.url);
const built=JSON.parse(await readFile(new URL('wrangler.json',file),'utf8'));
const source=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const db=source.previews.d1_databases.find(d=>d.binding==='DB');
const kv=source.previews.kv_namespaces.find(s=>s.binding==='SESSION');
if(!db||!kv||source.d1_databases.some(d=>d.database_id===db.database_id)||source.kv_namespaces.some(s=>s.id===kv.id))throw Error('Dedicated preview storage required.');
const config={
 name:'lalalandnails-portal-pilot',main:'pilot-entry.mjs',compatibility_date:built.compatibility_date,
 compatibility_flags:built.compatibility_flags,assets:built.assets,rules:built.rules,workers_dev:true,
 d1_databases:[db],kv_namespaces:[kv],images:{binding:'IMAGES'},send_email:[],
 triggers:{crons:['*/15 * * * *']},
 vars:{PORTAL_PILOT_ORIGIN:'https://lalalandnails-portal-pilot.camster915391.workers.dev'},
};
await writeFile(new URL('pilot-entry.mjs',file),`import app from './entry.mjs';
import {drain} from './pilot-dispatch.mjs';
export default {fetch:app.fetch, scheduled(_event,env,ctx){ctx.waitUntil(drain(env));}};
`);
const {build}=await import('esbuild');
await build({entryPoints:[new URL('../src/lib/pilot-dispatch.ts',import.meta.url).pathname],outfile:new URL('pilot-dispatch.mjs',file).pathname,bundle:true,platform:'neutral',format:'esm',external:['cloudflare:workers','node:*'],conditions:['worker','import','default']});
await writeFile(new URL('wrangler.pilot.json',file),JSON.stringify(config,null,2));
console.log('Prepared dedicated pilot Worker with preview storage and outbound dispatch disabled by default.');
