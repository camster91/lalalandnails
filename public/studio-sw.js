// For the studio app on Bianca's phone. It does one thing: show a clear screen when there is no signal.
// Nothing is saved on the phone: no bookings, clients or pages are cached.
const offline = `<!doctype html><html lang="en-CA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#330505"><title>No signal | Studio</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fffaf5;color:#330505;font:17px/1.5 system-ui,sans-serif;text-align:center}main{padding:24px;max-width:22rem}h1{font:400 30px/1.2 Georgia,serif;margin:0 0 10px}button{font:inherit;font-weight:600;margin-top:12px;min-height:48px;padding:10px 26px;border:0;border-radius:99px;background:#330505;color:#fff0c8}</style></head>
<body><main><h1>No signal</h1><p>The studio needs the internet to show your bookings. Nothing is lost.</p><button onclick="location.reload()">Try again</button></main><script>addEventListener('online',()=>location.reload())</script></body></html>`;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(() => new Response(offline, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })),
  );
});
