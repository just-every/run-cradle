import { reportClaimMs, reportRead } from '../authority/report-read.server'
import { AdmissionError } from '../admission/errors'
import { trustedPredicate } from '../admission/sql.server'
import type { RequestContext } from '../authority/ports'
import type { createRecordServices } from '../records/service.server'
import { baseAccess } from '../records/manual/base-access.server'
import { assertGuards } from '../records/fence.server'

export async function requireReportOwner(db: D1Database, records: ReturnType<typeof createRecordServices>, ctx: RequestContext, viewId: string) {
  const view = await records.metadata.readView(ctx, viewId)
  const access = await baseAccess(db, ctx, view.appId)
  if (!access?.canManage) throw new AdmissionError('forbidden', 'Only the base owner can manage saved-view reports.')
  const guard = trustedPredicate('EXISTS(SELECT 1 FROM record_views WHERE id=? AND app_id=? AND version=? AND deleted_at IS NULL)', [view.id, view.appId, view.version])
  const guards = [...access.guards, guard]
  await assertGuards(db, guards)
  return { view, guards }
}

export async function reportRecipientContext(db: D1Database, deliveryId: string, appId: string, recipientId: string, at: Date): Promise<RequestContext> {
  const recipient = await db.prepare(`SELECT p.human_id,p.authentication_epoch,o.email
    FROM authority_principals p JOIN operators o ON o.id=p.human_id
    WHERE p.id=? AND p.kind='human' AND p.state='active' AND o.active=1 AND o.email<>''`)
    .bind(recipientId).first<{ human_id: string; authentication_epoch: number; email: string }>()
  if (!recipient) throw new AdmissionError('forbidden', 'The report recipient is no longer an active operator.')
  const now = at.toISOString()
  return {
    requestId: deliveryId, now, ingress: 'schedule',
    principal: {
      id: recipientId, kind: 'human', humanId: recipient.human_id, sessionId: null, credentialId: null,
      issuedAt: now, expiresAt: new Date(Math.max(Date.now(), at.getTime()) + reportClaimMs).toISOString(),
      authenticationEpoch: recipient.authentication_epoch,
      [reportRead]: { deliveryId, appId, email: recipient.email },
    },
  }
}
