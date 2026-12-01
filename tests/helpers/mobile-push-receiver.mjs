import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'

export const pushEndpoint = 'https://fcm.googleapis.com/fcm/send/cradle-mobile-test'
export const pushPath = '/api/notifications/push'

/** Replace the browser vendor's edge while preserving the real Worker request and VAPID signature. */
export async function mobilePushReceiver() {
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({ method: request.method, headers: request.headers, bytes: Buffer.concat(chunks).length })
    response.writeHead(201).end()
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const url = `http://127.0.0.1:${server.address().port}/push`
  return {
    requests,
    async edge(request) {
      if (request.url !== pushEndpoint) return new Response(null, { status: 404 })
      const headers = Object.fromEntries(['authorization', 'ttl', 'topic'].map(name => [name, request.headers.get(name) ?? '']))
      const body = await request.arrayBuffer()
      const response = await fetch(url, { method: request.method, headers, redirect: 'manual',
        body: body.byteLength ? body : undefined })
      return new Response(null, { status: response.status })
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

export async function stubBrowserProvider(context) {
  await context.addInitScript(({ endpoint }) => {
    const storageKey = 'mobile-test-push-active'
    const current = () => sessionStorage.getItem(storageKey) ? {
      endpoint, unsubscribe: async () => { sessionStorage.removeItem(storageKey); return true },
    } : null
    Object.defineProperty(PushManager.prototype, 'getSubscription', { value: async () => current() })
    Object.defineProperty(PushManager.prototype, 'subscribe', { value: async options => {
      if (Notification.permission !== 'granted' || options.userVisibleOnly !== true) throw Error('Expected opt-in and a user-visible notification')
      window.mobileTestSubscriptionKey = options.applicationServerKey
      sessionStorage.setItem(storageKey, 'true')
      return current()
    } })
  }, { endpoint: pushEndpoint })
}

export async function assertPushDelivery(received, publicKey) {
  assert.equal(received.method, 'POST')
  assert.equal(received.bytes, 0)
  assert.equal(received.headers.ttl, '3600')
  const authorization = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(received.headers.authorization)
  assert.ok(authorization !== null, 'The push used VAPID authorization')
  assert.ok(authorization[2] === publicKey, 'The push used the device’s application server key')
  const [header, payload, signature] = authorization[1].split('.')
  const claims = JSON.parse(Buffer.from(payload, 'base64url'))
  assert.equal(claims.aud, new URL(pushEndpoint).origin)
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 86400)
  const key = await crypto.subtle.importKey('raw', Buffer.from(publicKey, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
    Buffer.from(signature, 'base64url'), Buffer.from(`${header}.${payload}`)), 'The receiver verified the signature')
}
