import type { PlatformBindings } from '../../core/platform/bindings'
import { createUlid } from '../../core/shared/ids'
import { AdmissionError } from '../admission/errors'
import { and, trustedPredicate } from '../admission/sql.server'
import type { RequestContext } from '../authority/ports'
import { assertGuards } from '../records/fence.server'
import type { createRecordServices } from '../records/service.server'
import { requireReportOwner } from './report-authority.server'
import { reportSlot } from './report-clock'
import { reportChange, type ReportRecipient, type SavedViewReports } from './report-contracts'
import { reportMailConfigured } from './report-mail.server'

const recipientsSql = `SELECT p.id,o.name,o.email FROM authority_memberships m
 JOIN authority_principals p ON p.id=m.principal_id AND p.kind='human' AND p.state='active'
 JOIN operators o ON o.id=p.human_id AND o.active=1 AND o.email<>''
 WHERE m.app_id=? AND m.state='active'`

export async function reportTimezone(db: D1Database) {
  const settings = await db.prepare('SELECT id,version,timezone FROM workspace_settings ORDER BY id LIMIT 1')
    .first<{ id: string; version: number; timezone: string }>()
  if (!settings) throw new AdmissionError('unconfigured', 'Workspace timezone is required for scheduled reports.')
  return settings
}

type ReportListRow = Omit<SavedViewReports['items'][number], 'latest'> & {
  deliveryState: NonNullable<SavedViewReports['items'][number]['latest']>['state'] | null
  slotLabel: string | null
  receiptId: string | null
  error: string | null
}

export function createReportSettings(env: PlatformBindings, records: ReturnType<typeof createRecordServices>, clock: () => Date) {
  const db = env.DB
  async function list(ctx: RequestContext, viewId: string): Promise<SavedViewReports> {
    const { view, guards } = await requireReportOwner(db, records, ctx, viewId)
    const [{ timezone }, recipients, schedules] = await Promise.all([
      reportTimezone(db),
      db.prepare(recipientsSql + ' AND (? OR p.id=?) ORDER BY o.name,p.id').bind(view.appId, view.visibility === 'app' ? 1 : 0, ctx.principal.id).all<ReportRecipient>(),
      db.prepare(`SELECT r.id,r.recipient_id AS recipientId,r.cadence,r.state,d.state AS deliveryState,
           d.slot_label AS slotLabel,d.receipt_id AS receiptId,d.error_message AS error
        FROM saved_view_reports r LEFT JOIN saved_view_report_deliveries d ON d.id=(
          SELECT id FROM saved_view_report_deliveries WHERE report_id=r.id ORDER BY slot DESC LIMIT 1
        ) WHERE r.view_id=? AND r.app_id=? AND (r.state<>'stopped' OR r.id IN (
          SELECT id FROM saved_view_reports WHERE view_id=? AND state='stopped' ORDER BY updated_at DESC,id DESC LIMIT 20
        )) ORDER BY r.state='stopped',r.created_at DESC,r.id DESC`)
        .bind(view.id, view.appId, view.id).all<ReportListRow>(),
    ])
    await assertGuards(db, guards)
    return {
      timezone, mailReady: reportMailConfigured(env), recipients: recipients.results,
      items: schedules.results.map(({ deliveryState, slotLabel, receiptId, error, ...item }) => ({
        ...item, latest: deliveryState ? { state: deliveryState, slotLabel: slotLabel!, receiptId, error } : null,
      })),
    }
  }
  async function change(ctx: RequestContext, viewId: string, raw: unknown) {
    const input = reportChange.parse(raw)
    const { view, guards } = await requireReportOwner(db, records, ctx, viewId)
    const now = clock().getTime()
    if (input.operation === 'stop') {
      const owner = and(...guards)
      await db.prepare(`UPDATE saved_view_reports SET state='stopped',updated_at=?
        WHERE id=? AND view_id=? AND state<>'stopped' AND ${owner.sql}`)
        .bind(now, input.reportId, view.id, ...owner.values).run()
      await assertGuards(db, guards)
      return
    }

    if (view.visibility === 'private' && input.recipientId !== ctx.principal.id) {
      throw new AdmissionError('forbidden', 'Only you can receive a report from your private view.')
    }
    if (!reportMailConfigured(env)) throw new AdmissionError('unconfigured', 'Configure SendGrid or Resend as the installation mail provider to send CSV attachments.')
    const settings = await reportTimezone(db)
    const recipient = trustedPredicate(`EXISTS(${recipientsSql} AND p.id=?)`, [view.appId, input.recipientId])
    const workspace = trustedPredicate('EXISTS(SELECT 1 FROM workspace_settings WHERE id=? AND version=?)', [settings.id, settings.version])
    const owner = and(...guards, recipient, workspace)
    const result = await db.prepare(`INSERT INTO saved_view_reports(id,view_id,app_id,owner_id,recipient_id,cadence,state,last_slot,created_at,updated_at)
      SELECT ?,?,?,?,?,?,'active',?,?,? WHERE ${owner.sql}
      ON CONFLICT(view_id,recipient_id) WHERE state IN ('active','paused') DO UPDATE SET
        state='active',owner_id=excluded.owner_id,cadence=excluded.cadence,
        last_slot=MAX(saved_view_reports.last_slot,excluded.last_slot),updated_at=excluded.updated_at
        WHERE saved_view_reports.state='paused'`)
      .bind(createUlid(), view.id, view.appId, ctx.principal.id, input.recipientId, input.cadence,
        reportSlot(now, settings.timezone, input.cadence), now, now, ...owner.values).run()
    if (result.meta.changes) return
    if (!await db.prepare(`SELECT 1 WHERE ${recipient.sql}`).bind(...recipient.values).first()) {
      throw new AdmissionError('forbidden', 'Choose an active operator who has access to this base.')
    }
    await assertGuards(db, [...guards, workspace])
    const existing = await db.prepare("SELECT cadence FROM saved_view_reports WHERE view_id=? AND recipient_id=? AND state='active'")
      .bind(view.id, input.recipientId).first<{ cadence: string }>()
    if (existing?.cadence !== input.cadence) {
      throw new AdmissionError('version_conflict', 'Stop the current schedule for this recipient before changing its frequency.')
    }
  }

  return { list, change }
}
