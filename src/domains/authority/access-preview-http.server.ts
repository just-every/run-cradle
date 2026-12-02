import { Hono } from 'hono'
import { z } from 'zod'
import { baseRoles } from '../records/manual/base-role'
import type { createAccessPreview } from './access-preview.server'
import { readBoundedJson } from './http.server'
import type { RequestContext } from './ports'
import { idSchema } from './validators'

const baseInput = z.object({ appId: idSchema }).strict()
const tableInput = baseInput.extend({ entityId: idSchema, target: z.union([idSchema, z.enum(baseRoles)]) })
const rowInput = z.union([
  z.object({ kind: z.enum(['all', 'any']), conditions: z.tuple([]) }).strict(),
  z.object({
    kind: z.literal('condition'),
    fieldId: idSchema,
    op: z.enum(['eq', 'ne', 'contains']),
    value: z.union([z.string().max(1000), z.boolean()]),
  }).strict(),
])
const previewInput = tableInput.extend({
  revision: z.string().min(1).max(400),
  cursor: z.string().min(1).max(600).optional(),
  draft: z.object({
    ruleId: idSchema.optional(),
    effect: z.enum(['allow', 'deny']),
    rows: rowInput.optional(),
    readableFieldIds: z.array(idSchema).max(1000),
  }).strict(),
})

export function accessPreviewHttp(service: ReturnType<typeof createAccessPreview>, authenticate: (request: Request) => Promise<RequestContext>) {
  const router = new Hono()
  const reply = (ctx: RequestContext, data: unknown) => ({
    data, meta: { requestId: ctx.requestId, apiVersion: 'cradle.api.v1', evaluatedAt: ctx.now, consistencyToken: ctx.requestId },
  })
  router.get('/', async c => {
    const ctx = await authenticate(c.req.raw)
    const { appId } = baseInput.parse(c.req.query())
    return c.json(reply(ctx, await service.options(ctx, appId)), 200, { 'Cache-Control': 'no-store' })
  })
  router.get('/rules', async c => {
    const ctx = await authenticate(c.req.raw)
    return c.json(reply(ctx, await service.rules(ctx, tableInput.parse(c.req.query()))), 200, { 'Cache-Control': 'no-store' })
  })
  router.post('/', async c => {
    const ctx = await authenticate(c.req.raw)
    const input = previewInput.parse(await readBoundedJson(c.req.raw, 32 * 1024))
    return c.json(reply(ctx, await service.preview(ctx, input)), 200, { 'Cache-Control': 'no-store' })
  })
  return router
}
