import { randomSecret, signToken, verifyToken } from '../../authority/crypto.server'

const encoder = new TextEncoder()
const proof = encoder.encode('cradle-view-share-password')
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

export function issueUnlockGrant(id: string, expiresAt: number, secret: string) {
  return signToken({ purpose: 'view-share-unlock', id, until: Math.min(expiresAt, Date.now() + unlockDuration) }, secret)
}

export async function hasUnlock(request: Request, id: string, secret: string) {
  const header = request.headers.get('authorization')
  if (!header || header.length > 512 || !header.startsWith('Bearer ')) return false
  try {
    const payload = await verifyToken(header.slice(7), secret) as { purpose: string; id: string; until: number }
    return payload.purpose === 'view-share-unlock' && payload.id === id && payload.until > Date.now()
  } catch {
    return false
  }
}
