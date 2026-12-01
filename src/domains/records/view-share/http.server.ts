import { Hono } from 'hono'
import { z } from 'zod'
import { createUlid } from '../../../core/shared/ids'
import { readJsonBody } from '../../../core/registry/body'
import { errorResponse } from '../../../core/registry/errors.server'
import { AdmissionError } from '../../admission/errors'
import type { RequestContext } from '../../authority/ports'
import { idSchema } from '../validators'
import { sharedViewAction, sharedViewCursorFormat, sharedViewCursorMaxLength } from './contracts'
import { createLinkInput, unavailable, unlockInput } from './credentials.server'
import type { createViewShares } from './service.server'

export const noSharedViewFraming = "frame-ancestors 'none'; base-uri 'none'"
export const sharedViewHeaders = {
  'cache-control': 'private, no-store',
  'content-security-policy': noSharedViewFraming,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
}
const optionalCursor = z.string().max(sharedViewCursorMaxLength).regex(sharedViewCursorFormat).optional()

export function sharedViewHttp(service: ReturnType<typeof createViewShares>,
  authenticate: (request: Request, ingress: RequestContext['ingress'], id: string) => Promise<RequestContext>) {
  const app = new Hono()
  app.all('*', async c => {
    const request = c.req.raw, url = new URL(request.url), requestId = createUlid()
    try {
      const action = url.pathname.match(sharedViewAction)
      if (action) {
        await service.limitPublic(request)
        const [, token, name] = action
        if (name === 'unlock' && request.method === 'POST') {
          if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') {
            throw new AdmissionError('forbidden', 'A same-origin request is required.')
          }
          const { password } = unlockInput.parse(await readJsonBody(request, 4096))
          const grant = await service.unlock(request, token!, password)
          return c.json({ grant }, 200, sharedViewHeaders)
        }
        if (name === 'data' && request.method === 'GET') {
          const cursor = optionalCursor.parse(url.searchParams.get('cursor') ?? undefined)
          const result = await service.read(request, token!, cursor)
          if (result.state === 'password') throw new AdmissionError('signed_out', 'Enter the shared-view password first.')
          if (result.state === 'stale') throw result.error
          return c.json(result.page, 200, sharedViewHeaders)
        }
        if (name === 'csv' && request.method === 'GET') {
          const csv = await service.csv(request, token!)
          return new Response(csv, { headers: { ...sharedViewHeaders, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="shared-view.csv"' } })
        }
        throw unavailable()
      }

      const match = url.pathname.match(/^\/api\/v1\/views\/([^/]+)\/share-links(?:\/([^/]+))?$/)
      if (!match) throw unavailable()
      const ctx = await authenticate(request, 'http', requestId), viewId = idSchema.parse(match[1])
      let data: unknown
      if (request.method === 'GET' && !match[2]) data = await service.list(ctx, viewId)
      else if (request.method === 'POST' && !match[2]) data = await service.create(ctx, viewId, createLinkInput.parse(await readJsonBody(request)))
      else if (request.method === 'DELETE' && match[2]) data = await service.revoke(ctx, viewId, idSchema.parse(match[2]))
      else throw unavailable()
      return c.json({ data, meta: { requestId, apiVersion: 'cradle.api.v1', evaluatedAt: ctx.now, consistencyToken: ctx.consistencyToken ?? '' } }, 200, sharedViewHeaders)
    } catch (error) {
      const response = errorResponse(error, requestId, 'Shared view')
      const headers = new Headers(response.headers)
      for (const [name, value] of Object.entries(sharedViewHeaders)) headers.set(name, value)
      return new Response(response.body, { status: response.status, headers })
    }
  })
  return app
}
