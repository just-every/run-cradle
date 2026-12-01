import { randomSecret, signToken, verifyToken } from '../../authority/crypto.server'
import { sharedViewPath } from './contracts'

const encoder = new TextEncoder()
const proof = encoder.encode('cradle-view-share-password')
const cookie = 'cradle_view_access'
const unlockDuration = 60 * 60 * 1000

async function derivedPassword(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100_000 },
    key, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'])
}

export async function protectPassword(password: string) {
  const salt = randomSecret()
  const signature = await crypto.subtle.sign('HMAC', await derivedPassword(password, salt), proof)
  return { salt, hash: btoa(String.fromCharCode(...new Uint8Array(signature))) }
}

export async function passwordMatches(password: string, protectedPassword: Awaited<ReturnType<typeof protectPassword>>) {
  const expected = Uint8Array.from(atob(protectedPassword.hash), char => char.charCodeAt(0))
  return crypto.subtle.verify('HMAC', await derivedPassword(password, protectedPassword.salt), expected, proof)
}

export async function unlockCookie(token: string, id: string, expiresAt: number, origin: string, secret: string) {
  const now = Date.now(), until = Math.min(expiresAt, now + unlockDuration)
  const grant = await signToken({ purpose: 'view-share-unlock', id, until }, secret)
  return `${cookie}=${grant}; Path=${sharedViewPath(token)}; Max-Age=${Math.ceil((until - now) / 1000)}; HttpOnly; SameSite=Lax${origin.startsWith('https:') ? '; Secure' : ''}`
}

export async function hasUnlock(request: Request, id: string, secret: string) {
  const cookies = request.headers.get('cookie')?.split(';') ?? []
  for (const value of cookies) {
    const entry = value.trim()
    if (!entry.startsWith(cookie + '=')) continue
    try {
      const payload = await verifyToken(entry.slice(cookie.length + 1), secret) as { purpose: string; id: string; until: number }
      if (payload.purpose === 'view-share-unlock' && payload.id === id && payload.until > Date.now()) return true
    } catch { /* Reject invalid or expired grants. */ }
  }
  return false
}
