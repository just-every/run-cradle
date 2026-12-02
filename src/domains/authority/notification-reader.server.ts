import { trustedPredicate } from '../admission/sql.server'
import type { RequestContext } from './ports'

type Recipient = { id: string; authentication_epoch: number }
const readers = new WeakMap<RequestContext, string>()

/** Background notifications use a recipient's policy, independent of an open browser session. */
export async function notificationReader(db: D1Database, ctx: RequestContext, operatorId: string) {
  const recipient = await db.prepare(`SELECT id,authentication_epoch FROM authority_principals
    WHERE human_id=? AND kind='human' AND state='active'`).bind(operatorId).first<Recipient>()
  if (!recipient) return null
  const current: RequestContext = { ...ctx, principal: {
    id: recipient.id, humanId: operatorId, kind: 'human', sessionId: null, credentialId: null,
    authenticationEpoch: recipient.authentication_epoch, issuedAt: ctx.now, expiresAt: ctx.principal.expiresAt,
  } }
  readers.set(current, operatorId)
  return current
}

export function notificationReadGuards(ctx: RequestContext) {
  const operatorId = readers.get(ctx)
  if (!operatorId) return null
  return [trustedPredicate(`EXISTS(
    SELECT 1 FROM authority_principals p JOIN operators o ON o.id=p.human_id
    JOIN cradle_base_operators mapping ON mapping.principal_id=p.id
    JOIN oa_operators base ON base.id=mapping.base_id
    WHERE p.id=? AND p.human_id=? AND p.kind='human' AND p.state='active' AND p.authentication_epoch=?
    AND o.active=1 AND base.status='active'
    AND NOT EXISTS(SELECT 1 FROM authority_guests WHERE principal_id=p.id)
  )`, [ctx.principal.id, operatorId, ctx.principal.authenticationEpoch])]
}
