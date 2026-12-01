import { bytes } from '../../../adapters/crypto.server'
import { AdmissionError } from '../../admission/errors'
import { open, seal } from '../../connections/crypto.server'

export function sharedViewCursor(secret: string) {
  const keyring = {
    currentVersion: '1',
    async key() {
      const key = await crypto.subtle.digest('SHA-256', bytes('cradle-shared-view-cursor:' + secret))
      return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
    },
  }
  return {
    async encode(linkId: string, cursor: string) {
      const { iv, ciphertext } = await seal(keyring, 'cradle', linkId, 'shared-view-page', cursor)
      return iv + '.' + ciphertext
    },
    async decode(linkId: string, cursor: string) {
      try {
        const [iv, ciphertext, ...remaining] = cursor.split('.')
        if (!iv || !ciphertext || remaining.length) throw new Error('Invalid cursor')
        return await open(keyring, 'cradle', linkId, 'shared-view-page', { keyVersion: keyring.currentVersion, iv, ciphertext })
      } catch {
        throw new AdmissionError('stale_cursor', 'The shared view page is no longer available.')
      }
    },
  }
}
