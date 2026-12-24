// A client's signed waiver, for Bianca only. Staff sign-in is required; nothing here is public or cached.
import type { APIRoute } from "astro";
import { getStaffAccess, privateHeaders } from "../../../lib/auth";
import { getD1 } from "../../../lib/db";
import { studioReady } from "./studio";
import { uuid, StudioError } from "../../../lib/studio-validation";
export const prerender = false;

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const GET: APIRoute = async ({ request, url }) => {
  const html = (body: string, status = 200) =>
    new Response(body, {
      status,
      headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" },
    });
  const access = await getStaffAccess(request);
  if (!access.user) return html("<p>Staff sign-in required.</p>", access.configured ? 401 : 503);
  try {
    const id = uuid(url.searchParams.get("id"));
    await studioReady();
    const row = await getD1()
      .prepare(
        "SELECT w.signed_at,w.signed_name,w.version,w.waiver_text,c.name FROM studio_client_waivers w JOIN studio_clients c ON c.id=w.client_id WHERE w.id=?",
      )
      .bind(id)
      .first<{ signed_at: number; signed_name: string; version: string; waiver_text: string; name: string }>();
    if (!row) return html("<p>Waiver not found.</p>", 404);
    const when = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", dateStyle: "long", timeStyle: "short" }).format(row.signed_at);
    return html(`<!doctype html><html lang="en-CA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Signed waiver · ${esc(row.name)}</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem;color:#2a1414}pre{white-space:pre-wrap;font:inherit}dl{display:grid;grid-template-columns:auto 1fr;gap:.3rem 1rem;border-top:1px solid #ddd;padding-top:1rem}dt{font-weight:600}@media print{button{display:none}}</style></head>
<body><pre>${esc(row.waiver_text)}</pre><dl><dt>Client</dt><dd>${esc(row.name)}</dd><dt>Signed as</dt><dd>${esc(row.signed_name)}</dd><dt>Signed on</dt><dd>${esc(when)} (Toronto time)</dd><dt>Version</dt><dd>${esc(row.version)}</dd></dl><p><button onclick="print()">Print or save as PDF</button></p></body></html>`);
  } catch (error) {
    return html(`<p>${error instanceof StudioError ? esc(error.message) : "This waiver is temporarily unavailable."}</p>`, error instanceof StudioError ? 400 : 503);
  }
};
