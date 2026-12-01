import { LAUNCH_APP_ID } from '../../apps/launch/contracts'
import { and, trustedPredicate } from '../admission/sql.server'
import { principalGuards } from '../authority/guards.server'
import type { AuthorityPermit, RequestContext } from '../authority/ports'

export const watchNoticeRows = "kind IN ('record-watch','record-watch-digest')"

/** A collaborator may have no Launch policy. Their native session owns only their watch inbox. */
export async function watchInboxGuard(db: D1Database, ctx: RequestContext) {
  const principal = ctx.principal
  if (principal.kind !== 'human' || !principal.humanId || !principal.sessionId || !principal.baseSessionId || principal.credentialId)
    return null
  const guard = and(...principalGuards(ctx), trustedPredicate(`EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)
    AND NOT EXISTS(SELECT 1 FROM authority_guests WHERE principal_id=?)
    AND (EXISTS(SELECT 1 FROM record_watches WHERE operator_id=?)
      OR EXISTS(SELECT 1 FROM notifications WHERE operator_id=? AND ${watchNoticeRows}))`,
    [principal.humanId, principal.id, principal.humanId, principal.humanId]))
  return await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first() ? guard : null
}

export async function watchInboxReplay(db: D1Database, ctx: RequestContext, command: { appId: string; action: string; provenance?: { policyVersion: number } }) {
  return command.appId === LAUNCH_APP_ID && command.provenance?.policyVersion === 0
    && ['notification.read', 'notification.read-all', 'preferences.update'].includes(command.action) && !!await watchInboxGuard(db, ctx)
}

export async function watchInboxPermit(db: D1Database, ctx: RequestContext, action: string): Promise<AuthorityPermit | null> {
  const guard = await watchInboxGuard(db, ctx)
  if (!guard) return null
  return {actor:{id:ctx.principal.id,kind:'human'},action,appId:LAUNCH_APP_ID,grantId:null,grantVersion:null,policyVersion:0,
    validUntil:ctx.principal.expiresAt,guards:[guard],reservationMutations:[],reservationIds:[]}
}
