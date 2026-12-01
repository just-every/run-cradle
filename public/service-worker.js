// Keep private documents and requests out of service-worker storage.
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.mode !== 'navigate' || url.origin !== self.location.origin ||
      (url.pathname !== '/app' && !url.pathname.startsWith('/app/'))) return
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cradle is offline</title><h1>Cradle is offline</h1><p>Reconnect and reload to open your workspace.</p></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )))
})

self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('Cradle', {
    body: 'You have a new workspace notification.',
    icon: '/brand/app-192.png',
    tag: 'cradle-inbox',
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const href = new URL('/app/notifications', self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const inbox = windows.find(client => client.url === href)
    if (inbox) await inbox.focus()
    else await self.clients.openWindow(href)
  })())
})
