import type { EntityRegistry } from '../authority/scope.server'
import { notificationContext } from './notification-authority.server'
import { pushRecipientGuard, type PushRecipient } from './push-recipient.server'
import { deliveryTime } from './clock'
import { pushEndpoint, vapidAuthorization, type PushKey } from './push-vapid.server'

const maxAttempts = 4
const minute = 60_000
const urgent = new Set(['decision-assigned', 'critical-risk-escalated', 'outage', 'weekly-digest'])

type Delivery = PushRecipient & {
  subscription_id: string; endpoint: string; due_at: number; expires_at: number; attempts: number
  eligible: number; timezone: string; quiet_hours_start: string; quiet_hours_end: string; settings_version: number; preferences_version: number
}

export function createPushDelivery(db: D1Database, entities: EntityRegistry, key: () => Promise<PushKey>, appOrigin: string) {
  // Shared by candidate selection and the atomic claim immediately before egress.
  const eligible = `n.unavailable=0 AND o.active=1 AND s.operator_id=n.operator_id
    AND (c.campaign_id IS NULL OR EXISTS(SELECT 1 FROM campaigns WHERE id=c.campaign_id AND archived_at IS NULL))
    AND NOT EXISTS(SELECT 1 FROM notification_reads WHERE notification_id=n.id AND operator_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM json_each(p.muted_json) WHERE value=c.event_kind)
    AND (c.event_kind<>'weekly-digest' OR COALESCE(p.digest_enabled,1)=1)`
  const joins = `JOIN channel_push_subscriptions s ON s.id=d.subscription_id
    JOIN notifications n ON n.id=d.notification_id JOIN operators o ON o.id=n.operator_id
    JOIN channel_notifications c ON c.notification_id=n.id LEFT JOIN channel_preferences p ON p.operator_id=o.id
    JOIN workspace_settings w ON w.id=(SELECT id FROM workspace_settings ORDER BY id LIMIT 1)`

  const finish = (job: Delivery, now: number, outcome: string | null, due: number | null, attempts = job.attempts) =>
    db.prepare(`UPDATE channel_push_deliveries SET outcome=?, due_at=?, updated_at=?
      WHERE subscription_id=? AND notification_id=? AND attempts=? AND due_at IS NOT NULL`)
      .bind(outcome, due, now, job.subscription_id, job.notification_id, attempts).run()

  async function send(job: Delivery, now: number, getKey: () => Promise<PushKey>) {
    if (!job.eligible) { await finish(job, now, 'suppressed', null); return }
    if (job.attempts >= maxAttempts) { await finish(job, now, 'failed', null); return }
    const defer = deliveryTime(now, job.timezone, job.quiet_hours_start, job.quiet_hours_end, urgent.has(job.kind))
    if (defer > now) { await finish(job, now, null, defer); return }

    const ctx = await notificationContext(db, job.notification_id, 'schedule', now)
    const guard = await pushRecipientGuard(db, entities, ctx, job)
    if (!guard) { await finish(job, now, 'suppressed', null); return }
    const endpoint = pushEndpoint(job.endpoint)
    const authorization = await vapidAuthorization(await getKey(), endpoint.origin, appOrigin, now)
    const claimed = await db.prepare(`UPDATE channel_push_deliveries SET attempts=attempts+1, due_at=?, updated_at=?
      WHERE subscription_id=? AND notification_id=? AND attempts=? AND due_at<=? AND expires_at>?
      AND EXISTS(SELECT 1 FROM channel_push_deliveries d ${joins}
        WHERE d.subscription_id=? AND d.notification_id=? AND ${eligible}
          AND w.version=? AND COALESCE(p.version,0)=?)
      AND (${guard.sql}) RETURNING attempts`).bind(now + minute, now, job.subscription_id, job.notification_id,
        job.attempts, now, now, job.subscription_id, job.notification_id, job.settings_version, job.preferences_version,
        ...guard.values).first<{ attempts: number }>()
    if (!claimed) return

    // An empty RFC 8030 message reveals no record, inbox content or identity to the push service.
    const status = await fetch(endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8_000),
      headers: { Authorization: authorization, TTL: '3600', Topic: 'cradle-inbox' } })
      .then(async response => { await response.body?.cancel(); return response.status }, () => 0)
    if (status === 404 || status === 410) {
      await db.prepare('DELETE FROM channel_push_subscriptions WHERE id=?').bind(job.subscription_id).run()
      return
    }
    const accepted = status >= 200 && status < 300
    const retry = (status === 0 || status === 429 || status >= 500) && claimed.attempts < maxAttempts
    await finish(job, now, accepted ? 'accepted' : retry ? null : 'failed', retry ? now + minute * 2 ** claimed.attempts : null, claimed.attempts)
  }

  return { async scheduled(now = Date.now()) {
    const jobs = await db.prepare(`SELECT d.*, s.endpoint, n.operator_id, n.subject_id, c.app_id, c.subject_type, c.campaign_id,
      (${eligible}) AS eligible, c.event_kind AS kind, COALESCE(p.timezone,w.timezone) AS timezone, w.quiet_hours_start, w.quiet_hours_end,
      w.version AS settings_version, COALESCE(p.version,0) AS preferences_version
      FROM channel_push_deliveries d ${joins}
      WHERE d.due_at<=? AND d.expires_at>? ORDER BY d.due_at LIMIT 24`)
      .bind(now, now).all<Delivery>()
    let currentKey: Promise<PushKey> | undefined
    for (const job of jobs.results) await send(job, now, () => currentKey ??= key())
    await db.prepare(`DELETE FROM channel_push_deliveries WHERE rowid IN (
      SELECT rowid FROM channel_push_deliveries WHERE expires_at<=? ORDER BY expires_at LIMIT 500)`).bind(now).run()
  } }
}
