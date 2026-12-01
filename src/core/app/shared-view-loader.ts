import { createIsomorphicFn } from '@tanstack/react-start'
import { sharedViewPath, sharedViewToken, type SharedViewDocument, type SharedViewPage } from '../../domains/records/view-share/contracts'

export const loadSharedView = createIsomorphicFn()
  .server(async (token: string, cursor?: string): Promise<SharedViewDocument> => {
    const { sharedViewDocument } = await import('./shared-view-document.server')
    return sharedViewDocument(token, cursor)
  })
  .client(async (token: string, cursor?: string): Promise<SharedViewDocument> => {
    if (!sharedViewToken.test(token)) return { state: 'unavailable' }
    const response = await fetch(sharedViewPath(token) + '/data' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), {
      credentials: 'omit',
    })
    if (response.ok) return { state: 'ready', page: await response.json() as SharedViewPage }
    if (response.status === 401) return { state: 'password' }
    if (response.status === 404) return { state: 'unavailable' }
    if (response.status === 409) return { state: 'stale' }
    if (response.status === 429) return { state: 'rate_limited' }
    throw new Error('This shared view could not be opened.')
  })
