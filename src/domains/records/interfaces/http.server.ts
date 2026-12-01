import { Hono } from 'hono'
import { z } from 'zod'
import { createUlid } from '../../../core/shared/ids'
import { readJsonBody } from '../../../core/registry/body'
import { errorResponse } from '../../../core/registry/errors.server'
import { AdmissionError } from '../../admission/errors'
import type { RequestContext } from '../../authority/ports'
import { idSchema } from '../validators'
import { interfaceVersion } from './definition'
import type { createInterfaces } from './service.server'

const versionParam = z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(interfaceVersion)
const sectionQuery = z.object({ cursor: z.string().max(20000).optional(), recordId: idSchema.optional() }).strict()
const root = '/api/v1/apps/:appId/interfaces'

export function interfaceHttp(service: ReturnType<typeof createInterfaces>,
  authenticate: (request: Request, ingress: RequestContext['ingress'], requestId: string) => Promise<RequestContext>) {
  const app = new Hono<{ Variables: { ctx: RequestContext } }>()
  app.onError((error, c) => errorResponse(error, c.get('ctx')?.requestId ?? createUlid(), c.req.method + ' ' + c.req.path))
  app.use('*', async (c, next) => {
    const request = c.req.raw
    c.set('ctx', await authenticate(request, 'http', createUlid()))
    if (request.method === 'POST' && request.headers.get('origin') !== new URL(request.url).origin) {
      throw new AdmissionError('forbidden', 'A same-origin request is required.')
    }
    await next()
    c.header('cache-control', 'no-store')
  })
  const envelope = (ctx: RequestContext, data: unknown) => ({
    data, meta: { requestId: ctx.requestId, apiVersion: 'cradle.api.v1', evaluatedAt: ctx.now, consistencyToken: ctx.consistencyToken ?? '' },
  })
  app.get(root, async c => c.json(envelope(c.var.ctx, await service.list(c.var.ctx, idSchema.parse(c.req.param('appId'))))))
  app.get(root + '/options', async c => c.json(envelope(c.var.ctx, await service.options(c.var.ctx, idSchema.parse(c.req.param('appId'))))))
  app.get(root + '/:pageId', async c => c.json(envelope(c.var.ctx, await service.read(c.var.ctx,
    idSchema.parse(c.req.param('appId')), idSchema.parse(c.req.param('pageId'))))))
  app.post(root + '/:pageId', async c => c.json(envelope(c.var.ctx, await service.publish(c.var.ctx,
    idSchema.parse(c.req.param('appId')), idSchema.parse(c.req.param('pageId')), await readJsonBody(c.req.raw, 32768)))))
  app.get(root + '/:pageId/history', async c => c.json(envelope(c.var.ctx, await service.history(c.var.ctx,
    idSchema.parse(c.req.param('appId')), idSchema.parse(c.req.param('pageId'))))))
  app.get(root + '/:pageId/versions/:version', async c => c.json(envelope(c.var.ctx, await service.read(c.var.ctx,
    idSchema.parse(c.req.param('appId')), idSchema.parse(c.req.param('pageId')), versionParam.parse(c.req.param('version'))))))
  app.get(root + '/:pageId/versions/:version/sections/:sectionId', async c => c.json(envelope(c.var.ctx, await service.section(c.var.ctx,
    idSchema.parse(c.req.param('appId')), idSchema.parse(c.req.param('pageId')), versionParam.parse(c.req.param('version')),
    idSchema.parse(c.req.param('sectionId')), sectionQuery.parse(c.req.query())))))
  app.notFound(c => errorResponse(new AdmissionError('not_found', 'Unknown interface route.'),
    c.var.ctx.requestId, c.req.method + ' ' + c.req.path))
  return app
}
