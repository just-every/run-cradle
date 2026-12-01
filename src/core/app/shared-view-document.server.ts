import { env } from 'cloudflare:workers'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { AdmissionError } from '../../domains/admission/errors'
import { sharedViewHeaders } from '../../domains/records/view-share/http.server'
import { sharedViewDocumentStatus, type SharedViewDocument } from '../../domains/records/view-share/contracts'
import { currentComposition } from './application-cache.server'

export async function sharedViewDocument(token: string, cursor?: string): Promise<SharedViewDocument> {
  for (const [name, value] of Object.entries(sharedViewHeaders)) setResponseHeader(name, value)
  setResponseHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'")
  try {
    const { runtime } = await currentComposition(env)
    const page = await runtime.records.viewShares.read(getRequest(), token, cursor)
    if (page) return { state: 'ready', page }
    setResponseHeader(sharedViewDocumentStatus, '401')
    return { state: 'password' }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'rate_limited') {
      setResponseHeader(sharedViewDocumentStatus, '429')
      return { state: 'rate_limited' }
    }
    if (error instanceof AdmissionError && error.code === 'stale_cursor') {
      setResponseHeader(sharedViewDocumentStatus, '409')
      return { state: 'stale' }
    }
    if (error instanceof Error && 'code' in error && ['not_found', 'forbidden', 'grant_expired', 'grant_revoked'].includes(String(error.code))) {
      setResponseHeader(sharedViewDocumentStatus, '404')
      return { state: 'unavailable' }
    }
    throw error
  }
}
