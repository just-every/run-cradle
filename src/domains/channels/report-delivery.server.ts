import type { PlatformBindings } from '../../core/platform/bindings'
import { createUlid } from '../../core/shared/ids'
import { AdmissionError } from '../admission/errors'
import { trustedPredicate } from '../admission/sql.server'
import { reportClaimMs, reportRead } from '../authority/report-read.server'
import type { createRecordServices } from '../records/service.server'
import { erasureAdmissionGuard } from '../lifecycle/file-writes.server'
import { auditOperation } from '../admission/operation-audit.server'
import { reportRecipientContext } from './report-authority.server'
import { reportSlot } from './report-clock'
import { prepareReportContent } from './report-content.server'
import type { ReportCadence } from './report-contracts'
import { reportMailConfigured, sendReportMail } from './report-mail.server'
import { reportTimezone } from './report-settings.server'

type Schedule = {
  id: string
  app_id: string
  recipient_id: string
  view_id: string
  entity_id: string
  cadence: ReportCadence
  slot: number
}
type Workspace = Awaited<ReturnType<typeof reportTimezone>>

export function createReportDelivery(env: PlatformBindings, records: ReturnType<typeof createRecordServices>, clock: () => Date) {
  const db = env.DB
  async function dispatch(report: Schedule, workspace: Workspace, at: Date) {
    const id = createUlid()
    const claimedAt = Date.now()
    const label = `${new Date(report.slot * 60_000).toISOString().slice(0, 10)} at 09:00 ${workspace.timezone}`
    const [claim] = await db.batch([
      db.prepare(`INSERT INTO saved_view_report_deliveries(id,report_id,slot,slot_label,state,created_at,updated_at)
        SELECT ?,id,?,?,'dispatching',?,? FROM saved_view_reports WHERE id=? AND cadence=? AND state='active' AND last_slot<?
        AND EXISTS(SELECT 1 FROM workspace_settings WHERE id=? AND version=?) ON CONFLICT(report_id,slot) DO NOTHING`)
        .bind(id, report.slot, label, claimedAt, claimedAt, report.id, report.cadence, report.slot, workspace.id, workspace.version),
      db.prepare(`UPDATE saved_view_reports SET last_slot=?,updated_at=? WHERE id=?
        AND EXISTS(SELECT 1 FROM saved_view_report_deliveries WHERE id=? AND report_id=saved_view_reports.id)`)
        .bind(report.slot, claimedAt, report.id, id),
    ])
    if (!claim?.meta.changes) return

    let result: Awaited<ReturnType<typeof sendReportMail>>
    try {
      if (!reportMailConfigured(env)) throw new AdmissionError('unconfigured', 'Configure SendGrid or Resend to send report attachments.')
      const ctx = await reportRecipientContext(db, id, report.app_id, report.recipient_id, at)
      const { message, guardsAtSend } = await prepareReportContent(db, records, ctx,
        { appId: report.app_id, entityId: report.entity_id, viewId: report.view_id }, label)
      await auditOperation(db, ctx, 'view.report.csv', report.app_id, 'saved-view-report')
      result = await sendReportMail(env, { ...message, deliveryId: id, from: env.MAIL_FROM!, to: [ctx.principal[reportRead]!.email] }, [
        ...guardsAtSend, erasureAdmissionGuard(new Date(claimedAt).toISOString()),
        trustedPredicate('EXISTS(SELECT 1 FROM workspace_settings WHERE id=? AND version=?)', [workspace.id, workspace.version]),
      ])
    } catch (error) {
      const message = error instanceof AdmissionError && ['capacity_limit', 'unconfigured'].includes(error.code)
        ? error.message : 'Could not prepare a report with the current view, records and recipient access.'
      result = { state: 'failed', receiptId: null, error: message }
    }
    await db.prepare("UPDATE saved_view_report_deliveries SET state=?,receipt_id=?,error_message=?,updated_at=? WHERE id=? AND state='dispatching'")
      .bind(result.state, result.receiptId, result.error, Date.now(), id).run()
  }

  return { async scheduled() {
    await db.prepare(`UPDATE saved_view_report_deliveries SET state='unknown',error_message=?,updated_at=?
      WHERE state='dispatching' AND updated_at<=?`)
      .bind('Dispatch was interrupted. Provider acceptance is unknown and this slot will not be resent.', Date.now(), Date.now() - reportClaimMs).run()
    if (!await db.prepare("SELECT 1 FROM saved_view_reports WHERE state='active' LIMIT 1").first()) return

    const at = clock()
    const workspace = await reportTimezone(db)
    const slots = (['daily', 'weekly', 'monthly'] as const).map(cadence => reportSlot(at.getTime(), workspace.timezone, cadence))
    const due = await db.prepare(`WITH due(cadence,slot) AS (VALUES ('daily',?),('weekly',?),('monthly',?))
      SELECT r.id,r.app_id,r.recipient_id,r.view_id,v.entity_id,r.cadence,due.slot
      FROM due JOIN saved_view_reports r ON r.cadence=due.cadence AND r.last_slot<due.slot
      JOIN record_views v ON v.id=r.view_id AND v.app_id=r.app_id WHERE r.state='active'
      ORDER BY r.last_slot,r.id LIMIT 10`).bind(...slots).all<Schedule>()
    for (const report of due.results) await dispatch(report, workspace, at)
  } }
}
