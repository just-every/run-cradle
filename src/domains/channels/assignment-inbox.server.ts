import type { RequestContext } from '../authority/ports'
import { principalGuards } from '../authority/guards.server'
import { and, trustedPredicate } from '../admission/sql.server'
import { CHANNEL_APP } from './settings.server'

/** Native operators can open their own assignments without a Launch membership. */
export async function assignmentInboxAccess(db: D1Database, ctx: RequestContext) {
  const {id, kind, humanId, sessionId, baseSessionId, credentialId} = ctx.principal
  if (kind !== 'human' || !humanId || !sessionId || !baseSessionId || credentialId) return null
  const guards = [
    ...principalGuards(ctx),
    trustedPredicate('EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)', [humanId]),
    trustedPredicate('NOT EXISTS(SELECT 1 FROM authority_memberships WHERE principal_id=? AND app_id=?)', [id, CHANNEL_APP]),
    trustedPredicate("EXISTS(SELECT 1 FROM notifications WHERE operator_id=? AND kind='record-assigned')", [humanId]),
  ]
  const current = and(...guards)
  if (!await db.prepare(`SELECT 1 WHERE ${current.sql}`).bind(...current.values).first()) return null
  return {guards, rowPredicate: and(current, trustedPredicate("operator_id=? AND kind='record-assigned'", [humanId]))}
}
