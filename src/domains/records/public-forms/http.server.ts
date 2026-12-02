import { Hono } from 'hono'
import { z } from 'zod'
import type { Failure } from '../../../contracts/primitives'
import { createUlid } from '../../../core/shared/ids'
import { errorResponse } from '../../../core/registry/errors.server'
import { readBoundedJson } from '../../authority/http.server'
import type { RequestContext } from '../../authority/ports'
import { idSchema } from '../validators'
import type { createPublicFormLinks } from './links.server'
import type { createPublicFormService } from './service.server'

const controls = z.object({ action: z.enum(['publish', 'close', 'rotate']) }).strict()
const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }

export function publicFormHttp(links: ReturnType<typeof createPublicFormLinks>, forms: ReturnType<typeof createPublicFormService>,
  authenticate: (request: Request, ingress: RequestContext['ingress'], id: string) => Promise<RequestContext>) {
  const app = new Hono()
  for (const method of ['GET', 'POST'] as const) app.on(method, '/api/v1/forms/:id/public-link', async c => {
    const requestId = createUlid()
    try {
      const request = c.req.raw
      const ctx = await authenticate(request, 'http', requestId)
      const action = method === 'POST' ? controls.parse(await readBoundedJson(request, 1024)).action : undefined
      const data = await links.manage(ctx, idSchema.parse(c.req.param('id')), action)
      return c.json({ data, meta: { requestId, apiVersion: 'cradle.api.v1', evaluatedAt: ctx.now, consistencyToken: '' } }, 200, privateHeaders)
    } catch (error) { return errorResponse(error, requestId, 'Manage public form link') }
  })

  app.post('/api/v1/public-forms/:token', async c => {
    const requestId = createUlid()
    const operation = 'Submit public form'
    try {
      await forms.submit(c.req.param('token'), c.req.raw)
      return c.json({ received: true }, 200, privateHeaders)
    } catch (error) {
      const response = errorResponse(error, requestId, operation)
      const { status } = response
      const { error: { code, retry } } = await response.json() as Failure
      // Form submission errors may describe table rules or existing records.
      const messages: Record<number, string> = {
        400: 'Check your answers and try again.',
        403: 'Verification failed. Complete the challenge and try again.',
        404: 'This form link is unavailable.',
        409: 'The response could not be saved. Check your answers or reload the form.',
        413: 'This response is too large.',
        429: 'Too many attempts. Try again in a minute.',
        503: 'Verification is temporarily unavailable. Try again.',
      }
      const headers = new Headers(response.headers)
      headers.set('referrer-policy', privateHeaders['referrer-policy'])
      if (status === 429) headers.set('retry-after', '60')
      const message = messages[status] ?? 'The response could not be saved.'
      return Response.json({ error: { requestId, operation, code, retry, message } }, { status, headers })
    }
  })
  return app
}
