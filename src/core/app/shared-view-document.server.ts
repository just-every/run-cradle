import { env } from 'cloudflare:workers'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { sharedViewHeaders } from '../../domains/records/view-share/http.server'
import { sharedViewDocumentStatus, type SharedViewDocument } from '../../domains/records/view-share/contracts'
import { currentComposition } from './application-cache.server'

export async function sharedViewDocument(token: string, cursor?: string): Promise<SharedViewDocument> {
  for (const [name, value] of Object.entries(sharedViewHeaders)) setResponseHeader(name, value)
  try {
    const { runtime } = await currentComposition(env)
    const request = getRequest(), shares = runtime.records.viewShares
    await shares.limitPublic(request)
    const result = await shares.read(request, token, cursor)
    // The browser checks every ancestor, including when the parent hides its referrer.
    if (result.embedOrigins.length) setResponseHeader('content-security-policy', `frame-ancestors ${result.embedOrigins.join(' ')}; base-uri 'none'`)
    if (result.state === 'ready') return { state: 'ready', page: result.page }
    setResponseHeader(sharedViewDocumentStatus, result.state === 'password' ? '401' : '409')
    return { state: result.state }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'rate_limited') {
      setResponseHeader(sharedViewDocumentStatus, '429')
      return { state: 'rate_limited' }
    }
    if (error instanceof Error && 'code' in error && ['not_found', 'forbidden', 'grant_expired', 'grant_revoked'].includes(String(error.code))) {
      setResponseHeader(sharedViewDocumentStatus, '404')
      return { state: 'unavailable' }
    }
    throw error
  }
}
