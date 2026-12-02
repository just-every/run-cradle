import { Hono } from 'hono'
import { createUlid } from '../../core/shared/ids'
import { errorResponse } from '../../core/registry/errors.server'
import { AdmissionError } from '../admission/errors'
import { readBoundedJson } from '../authority/http.server'
import type { RequestContext } from '../authority/ports'
import { idSchema } from '../records/validators'
import type { createReportSettings } from './report-settings.server'

export function reportHttp(reports: ReturnType<typeof createReportSettings>, authenticate: (request: Request) => Promise<RequestContext>) {
  const app = new Hono()
  app.onError(error => errorResponse(error, createUlid(), 'Saved-view reports'))
  app.all('/api/v1/views/:viewId/reports', async c => {
    const request = c.req.raw
    if (request.method !== 'GET' && request.method !== 'POST') return c.body(null, 405)
    const ctx = await authenticate(request)
    const viewId = idSchema.parse(c.req.param('viewId'))
    if (request.method === 'POST') {
      if (request.headers.get('origin') !== new URL(request.url).origin) throw new AdmissionError('forbidden', 'A same-origin owner request is required.')
      await reports.change(ctx, viewId, await readBoundedJson(request))
    }
    return c.json({ data: await reports.list(ctx, viewId), meta: {
      requestId: ctx.requestId, apiVersion: 'cradle.api.v1', evaluatedAt: ctx.now,
    } }, 200, { 'cache-control': 'no-store' })
  })
  return app
}
