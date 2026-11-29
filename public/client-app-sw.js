self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.mode==='navigate' && url.origin===self.location.origin && url.pathname==='/client'){
    event.respondWith(fetch(event.request).catch(()=>new Response('<html lang="en"><meta name="viewport" content="width=device-width"><title>La La Land</title><main><h1>You’re offline</h1><p>Reconnect to view your visits or book an appointment.</p><a href="/client">Try again</a></main></html>',{headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})));
  }
});
self.addEventListener('push',event=>event.waitUntil(self.registration.showNotification('La La Land Nail Hub',{body:'There’s an update in your client portal.',icon:'/client-app/icon-192.png',tag:'studio-update'})));
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil(self.clients.openWindow('/client'));});
