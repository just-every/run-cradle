import { and, trustedPredicate } from '../admission/sql.server'
import { automationRecipient } from '../automations/recipients.server'
import { runSnapshot, type AutomationRun } from '../automations/run-store.server'
import type { RequestContext } from '../authority/ports'
import type { EntityRegistry } from '../authority/scope.server'
import { commentRecipientGuards } from './comment-recipient.server'
import type { NotificationKind } from './ports'
import { legacyRecipientGuards } from './recipient.server'
import { CHANNEL_APP } from './settings.server'

export type PushRecipient = {
  notification_id: string
  app_id: string
  campaign_id: string | null
  kind: NotificationKind
  operator_id: string
  subject_id: string | null
  subject_type: string
}

export async function pushRecipientGuard(db: D1Database, entities: EntityRegistry, ctx: RequestContext, notice: PushRecipient) {
  const { app_id: appId, operator_id: operatorId, subject_id: recordId, subject_type: entityId } = notice
  if (!recordId) return null
  try {
    if (notice.kind === 'comment-mentioned' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(entityId)) {
      return and(...await commentRecipientGuards(db, entities, ctx, { notificationId: notice.notification_id, appId, entityId, recordId, operatorId }))
    }
    if (appId === CHANNEL_APP) {
      const guards = await legacyRecipientGuards(db, { kind: notice.kind, operatorId, campaignId: notice.campaign_id,
        subjectId: recordId, subjectType: entityId, eventId: notice.notification_id }, ctx.now)
      return guards && and(...guards)
    }
    if (entityId === 'automation-run') {
      const run = await db.prepare(`SELECT r.*, b.app_id, b.entity_id FROM automation_runs r
        JOIN record_automation_bindings b ON b.automation_id=r.automation_id WHERE r.id=? AND b.app_id=?`).bind(recordId, appId).first<AutomationRun>()
      if (!run) return null
      const ref = runSnapshot(run).event.ref
      const { guard } = await automationRecipient(db, entities, ctx, { ...ref, operatorId })
      return and(guard, trustedPredicate(`EXISTS(SELECT 1 FROM automation_runs r JOIN record_automation_bindings b ON b.automation_id=r.automation_id
        WHERE r.id=? AND b.app_id=?)`, [recordId, appId]))
    }
    return (await automationRecipient(db, entities, ctx, { appId, entityId, recordId, operatorId })).guard
  } catch (error) {
    if (error instanceof Error && 'code' in error && ['forbidden', 'not_found'].includes(String(error.code))) return null
    throw error
  }
}
