import type { RequestContext } from './ports'
import { trustedPredicate } from '../admission/sql.server'

/** This capability is constructed by the scheduler after a durable claim. */
export type ReportRead = { deliveryId: string; appId: string; email: string }
export const reportRead = Symbol('scheduled saved-view report')
export const reportClaimMs = 5 * 60_000

export function reportReadGuard(ctx: RequestContext, binding: ReportRead) {
  return trustedPredicate(`EXISTS(
    SELECT 1 FROM saved_view_report_deliveries d JOIN saved_view_reports r ON r.id=d.report_id
    JOIN manual_record_bases b ON b.id=r.app_id
    JOIN record_views v ON v.id=r.view_id AND v.app_id=r.app_id AND v.deleted_at IS NULL
      AND (v.visibility='app' OR (v.visibility='private' AND v.owner_id=r.recipient_id))
    JOIN authority_principals owner ON owner.id=r.owner_id AND owner.state='active'
    JOIN operators owner_operator ON owner_operator.id=owner.human_id AND owner_operator.active=1
    JOIN authority_memberships m ON m.app_id=r.app_id AND m.principal_id=r.owner_id AND m.state='active'
    JOIN authority_principals reader ON reader.id=r.recipient_id AND reader.human_id=?
    JOIN operators recipient ON recipient.id=reader.human_id AND recipient.active=1 AND recipient.email=?
    WHERE (b.owner_id=r.owner_id OR EXISTS(SELECT 1 FROM manual_base_roles mr
      WHERE mr.app_id=r.app_id AND mr.principal_id=r.owner_id AND mr.policy_id=m.policy_id AND mr.role='owner'))
      AND d.id=? AND d.state='dispatching' AND d.updated_at>unixepoch('subsec')*1000-?
      AND r.state='active' AND r.app_id=? AND r.recipient_id=?
  )`, [ctx.principal.humanId, binding.email, binding.deliveryId, reportClaimMs, binding.appId, ctx.principal.id])
}
