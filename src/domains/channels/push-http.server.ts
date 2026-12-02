import seed from '../../../seed.json'
import { Hono } from 'hono'
import { z } from 'zod'
import { ApiError, errorResponse } from '../../core/registry/errors.server'
import { readJsonBody } from '../../core/registry/body'
import { createUlid } from '../../core/shared/ids'
import { and } from '../admission/sql.server'
import { principalGuards } from '../authority/guards.server'
import type { RequestContext } from '../authority/ports'
import { pushEndpoint, type PushKey } from './push-vapid.server'

const devicesPerOperator = seed.limits.webPushDevicesPerOperator
const requestSchema = z.object({
  action: z.enum(['status', 'enable', 'disable']),
  endpoint: z.string().url().max(2048),
}).strict()

export function createPushHttp(db: D1Database, authenticate: (request: Request) => Promise<RequestContext>, key: () => Promise<PushKey>) {
  const router = new Hono()
  router.all('/api/notifications/push', async c => {
    const requestId = createUlid()
    try {
      const ctx = await authenticate(c.req.raw)
      const { humanId, kind, sessionId } = ctx.principal
      if (kind !== 'human' || !humanId || !sessionId) throw new ApiError('forbidden', 'A current operator session is required.')
      const meta = { requestId, apiVersion: 'cradle.api.v1', evaluatedAt: ctx.now, consistencyToken: '' }
      const respond = (data: unknown) => c.json({ data, meta }, 200, { 'Cache-Control': 'no-store' })
      if (c.req.method === 'GET') return respond({ publicKey: (await key()).publicKey })
      if (c.req.method !== 'POST') return c.body(null, 405, { Allow: 'GET, POST' })
      const { action, endpoint: rawEndpoint } = requestSchema.parse(await readJsonBody(c.req.raw))
      const endpoint = pushEndpoint(rawEndpoint).href
      const guard = and(...principalGuards(ctx))
      const now = Date.parse(ctx.now)
      if (action === 'enable') {
        const result = await db.prepare(`
          INSERT INTO channel_push_subscriptions (id, operator_id, endpoint, created_at, updated_at)
          SELECT ?, id, ?, ?, ? FROM operators WHERE id=? AND active=1 AND (${guard.sql})
            AND ((SELECT count(*) FROM channel_push_subscriptions WHERE operator_id=operators.id)<?
              OR EXISTS(SELECT 1 FROM channel_push_subscriptions WHERE operator_id=operators.id AND endpoint=?))
          ON CONFLICT(endpoint) DO UPDATE SET updated_at=excluded.updated_at
          WHERE channel_push_subscriptions.operator_id=excluded.operator_id
        `).bind(createUlid(now), endpoint, now, now, humanId, ...guard.values, devicesPerOperator, endpoint).run()
        if (!result.meta.changes) throw new ApiError('version_conflict', `This browser is already linked to another operator, or you have reached the ${devicesPerOperator}-device limit.`)
      }
      if (action === 'disable') {
        await db.prepare(`DELETE FROM channel_push_subscriptions WHERE endpoint=? AND operator_id=? AND (${guard.sql})`)
          .bind(endpoint, humanId, ...guard.values).run()
      }
      const status = await db.prepare(`
        SELECT (SELECT outcome FROM channel_push_deliveries d WHERE d.subscription_id=s.id AND d.outcome IN ('accepted','failed')
          ORDER BY d.updated_at DESC, d.notification_id DESC LIMIT 1) AS outcome
        FROM channel_push_subscriptions s WHERE s.endpoint=? AND s.operator_id=? AND (${guard.sql})
      `).bind(endpoint, humanId, ...guard.values).first<{ outcome: 'accepted' | 'failed' | null }>()
      return respond({ enabled: !!status, deliveryFailed: status?.outcome === 'failed' })
    } catch (error) { return errorResponse(error, requestId, 'notifications.push') }
  })
  return router
}
