import { ApiError } from '../../core/registry/errors'

export type PushKey = { publicKey: string; privateKey: JsonWebKey }
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))

export async function installationPushKey(storage: DurableObjectStorage): Promise<PushKey> {
  const existing = await storage.get<PushKey>('web-push-vapid-v1')
  if (existing) return existing
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const key = {
    publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))),
    privateKey: await crypto.subtle.exportKey('jwk', keys.privateKey),
  }
  await storage.put('web-push-vapid-v1', key)
  return key
}

/** Browser push services are the only outbound destinations a device can register. */
export function pushEndpoint(value: string): URL {
  let url: URL
  const invalid = () => new ApiError('validation', 'This browser push endpoint is unsupported.')
  try { url = new URL(value) } catch { throw invalid() }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) throw invalid()
  const path = url.pathname
  const supported =
    url.hostname === 'fcm.googleapis.com' && /^\/fcm\/send\/[\w:%-]+$/.test(path) && !url.search ||
    url.hostname === 'updates.push.services.mozilla.com' && /^\/wpush\/v[12]\/[\w%=-]+$/.test(path) && !url.search ||
    url.hostname === 'web.push.apple.com' && /^\/[\w%-]+$/.test(path) && !url.search ||
    /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname) && /^\/w\/?$/.test(path) && /^\?token=/.test(url.search)
  if (!supported) throw invalid()
  return url
}

export async function vapidAuthorization(key: PushKey, audience: string, contact: string, now: number) {
  const signingKey = await crypto.subtle.importKey('jwk', key.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const token = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({ aud: audience, ...(contact.startsWith('https://') ? { sub: contact } : {}), exp: Math.floor(now / 1000) + 3600 })}`
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, new TextEncoder().encode(token))
  return `vapid t=${token}.${base64url(new Uint8Array(signature))}, k=${key.publicKey}`
}
