import { createUlid } from '../../core/shared/ids'
import { canonicalHash } from '../admission/canonical'
import { and, identifier, registerTable, trustedPredicate } from '../admission/sql.server'
import type { AdmissionPort, SqlMutation, SqlPredicate } from '../admission/ports'
import type { RequestContext } from '../authority/ports'
import { notificationReader } from '../authority/notification-reader.server'
import type { EntityRegistry } from '../authority/scope.server'
import type { createRecordServices } from '../records/service.server'
import type { WatchFrequency, WatchTarget } from '../records/watch-contracts'
import { localParts } from './clock'
import { createChannelsIntegration } from './integration.server'
import { NOTIFICATION_APP } from './mail-authority.server'
import { notificationContext, notificationPrincipalGuard } from './notification-authority.server'
import type { ChannelEffects } from './ports'
import { readableWatchChange, watchAccessLost, watchFacts, type WatchFact } from './watch-projection.server'

const events = registerTable('record_watch_events', ['event_id', 'operator_id', 'digest_date', 'notification_id', 'watch_ids'])
const pending = "w.digest_date IS NULL AND w.notification_id IS NULL AND w.watch_ids<>'[]'"
const digestMinute = 9 * 60
const nextDate = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10)
const writableEvent = (fact: WatchFact) => trustedPredicate(
  'event_id=? AND operator_id=? AND digest_date IS ? AND notification_id IS NULL',
  [fact.event_id, fact.operator_id, fact.digest_date],
)
async function retryOnNextTick(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'version_conflict')) throw error
  }
}
type Watch = { id: string; target_kind: WatchTarget['kind']; target_id: string; frequency: WatchFrequency }

export function createWatchDelivery(db: D1Database, admission: AdmissionPort, services: ReturnType<typeof createRecordServices>, entities: EntityRegistry) {
  async function matchingWatches(ctx: RequestContext, fact: WatchFact, change: NonNullable<Awaited<ReturnType<typeof readableWatchChange>>>) {
    const { ref, scope } = change
    const rows = await db.prepare(`SELECT id,target_kind,target_id,frequency FROM record_watches
      WHERE operator_id=? AND app_id=? AND entity_id=? AND id IN (SELECT value FROM json_each(?))`)
      .bind(fact.operator_id, ref.appId, ref.entityId, fact.watch_ids).all<Watch>()
    const matches: Watch[] = []
    const guards: SqlPredicate[] = []
    for (const watch of rows.results) {
      if (watch.target_kind === 'view') {
        try {
          const view = await services.metadata.readView(ctx, watch.target_id)
          if (view.appId !== ref.appId || view.entityId !== ref.entityId) continue
          // Once staged, the fact has already matched the view. Recheck its access
          // without making a subsequent row edit retroactively change that match.
          if (fact.digest_date === null) {
            const descriptor = services.descriptors.get(ref.appId, ref.entityId)
            const row = trustedPredicate(`${identifier(descriptor.idColumn)}=?`, [ref.recordId])
            const page = await services.reader.query(ctx, { ...scope, rowPredicate: and(scope.rowPredicate, row) },
              { filter: view.filter, fields: [], limit: 1 })
            const record = page.items[0]
            if (!record) continue
            guards.push(trustedPredicate(`EXISTS(SELECT 1 FROM ${identifier(descriptor.table.tableId)}
              WHERE ${row.sql} AND ${identifier(descriptor.versionColumn)}=?)`, [ref.recordId, record.version]))
          }
          guards.push(trustedPredicate('EXISTS(SELECT 1 FROM record_views WHERE id=? AND version=?)', [view.id, view.version]))
        } catch (error) {
          if (watchAccessLost(error)) continue
          throw error
        }
      }
      matches.push(watch)
    }
    for (const match of matches)
      guards.push(trustedPredicate('EXISTS(SELECT 1 FROM record_watches WHERE id=? AND frequency=?)', [match.id, match.frequency]))
    return { matches, guards }
  }

  async function publish(ctx: RequestContext, facts: WatchFact[], effects: ChannelEffects, digest?: { date: string; watchIds: string[] }) {
    const action = 'record-watch.notify'
    const mutations = facts.map((fact): SqlMutation => {
      const where = writableEvent(fact)
      if (effects.notificationId)
        return { kind: 'update', table: events, set: { notification_id: effects.notificationId, watch_ids: '[]' }, where, expectedRows: 1 }
      if (digest)
        return { kind: 'update', table: events, set: { digest_date: digest.date, watch_ids: JSON.stringify(digest.watchIds) }, where, expectedRows: 1 }
      return { kind: 'delete', table: events, where, expectedRows: 1 }
    })
    await admission.commit(ctx, {
      action, appId: NOTIFICATION_APP, commandId: ctx.requestId,
      canonicalInputHash: await canonicalHash({ facts: facts.map(fact => fact.event_id), digest: digest ?? null }),
      permit: { actor: { id: ctx.principal.id, kind: 'system' }, action, appId: NOTIFICATION_APP, grantId: null, grantVersion: null,
        policyVersion: 1, validUntil: ctx.principal.expiresAt, guards: [notificationPrincipalGuard(ctx.principal.authenticationEpoch)],
        reservationMutations: [], reservationIds: [] },
      guards: effects.guards, mutations: [...effects.mutations, ...mutations], audit: [], events: [], outbox: [], committedResult: {},
    })
  }

  async function stage(fact: WatchFact, now: number, timezone: string) {
    const ctx = await notificationContext(db, createUlid(), 'schedule', now)
    const recipient = await notificationReader(db, ctx, fact.operator_id)
    const change = recipient && await readableWatchChange(db, services.policy, entities, recipient, fact)
    const empty: ChannelEffects = { guards: [], mutations: [] }
    if (!recipient || !change) return publish(ctx, [fact], empty)
    const { matches, guards } = await matchingWatches(recipient, fact, change)
    if (!matches.length) return publish(ctx, [fact], empty)
    guards.push(change.guard)
    if (!matches.some(watch => watch.frequency === 'immediate')) {
      const local = localParts(Date.parse(fact.created_at), timezone)
      return publish(ctx, [fact], { ...empty, guards }, {
        date: local.minute < digestMinute ? local.date : nextDate(local.date), watchIds: matches.map(watch => watch.id),
      })
    }
    const integration = createChannelsIntegration(db, async () => ({
      guards, title: 'Watched record changed', body: 'Open the record to review the change.',
    }))
    const { ref } = change
    const effects = await integration.notification(ctx, { kind: 'record-watch', operatorId: fact.operator_id,
      campaignId: null, subjectId: ref.recordId, subjectType: ref.entityId, appId: ref.appId, eventId: fact.event_id })
    return publish(ctx, [fact], effects)
  }

  async function digest(operatorId: string, date: string, now: number) {
    const facts = (await db.prepare(`${watchFacts} WHERE w.operator_id=? AND w.digest_date=? AND w.notification_id IS NULL AND w.watch_ids<>'[]'
      ORDER BY w.created_at,w.event_id`).bind(operatorId, date).all<WatchFact>()).results
    if (!facts.length) return
    const ctx = await notificationContext(db, createUlid(), 'schedule', now)
    const recipient = await notificationReader(db, ctx, operatorId)
    const visible: WatchFact[] = [], unavailable: WatchFact[] = [], guards: SqlPredicate[] = []
    for (const fact of facts) {
      const change = recipient && await readableWatchChange(db, services.policy, entities, recipient, fact)
      const matching = recipient && change && await matchingWatches(recipient, fact, change)
      if (change && matching && matching.matches.some(watch => watch.frequency === 'daily')) {
        visible.push(fact)
        guards.push(change.guard, ...matching.guards)
      } else {
        unavailable.push(fact)
      }
    }
    if (unavailable.length) await publish(ctx, unavailable, { guards: [], mutations: [] })
    if (!visible.length) return
    guards.push(trustedPredicate(`NOT EXISTS(SELECT 1 FROM record_watch_events w WHERE ${pending} AND w.operator_id=? AND w.created_at<=?)
      AND (SELECT count(*) FROM record_watch_events WHERE operator_id=? AND digest_date=? AND notification_id IS NULL AND watch_ids<>'[]')=?`,
    [operatorId, ctx.now, operatorId, date, visible.length]))
    const integration = createChannelsIntegration(db, async () => ({
      guards, title: 'Daily record watch digest', body: 'Review changes to your watched records.',
    }))
    const digestContext = { ...ctx, requestId: createUlid() }
    const effects = await integration.notification(digestContext, { kind: 'record-watch-digest', operatorId,
      campaignId: null, subjectId: date, subjectType: 'record-watch-digest', appId: NOTIFICATION_APP, eventId: `record-watch-digest:${date}` })
    await publish(digestContext, visible, { ...effects, guards: [...guards, ...effects.guards] })
  }

  return { async tick(now: number) {
    const first = await db.prepare(`SELECT 1 FROM record_watch_events w WHERE w.notification_id IS NULL AND w.watch_ids<>'[]' LIMIT 1`).first()
    if (!first) return
    const workspace = await db.prepare('SELECT timezone FROM workspace_settings ORDER BY id LIMIT 1').first<{ timezone: string }>()
    if (!workspace) throw new Error('Workspace timezone is required for record watch delivery.')
    const facts = (await db.prepare(`${watchFacts} WHERE ${pending} AND w.created_at<=? ORDER BY w.created_at,w.event_id,w.operator_id LIMIT 100`)
      .bind(new Date(now).toISOString()).all<WatchFact>()).results
    for (const fact of facts) await retryOnNextTick(() => stage(fact, now, workspace.timezone))
    if (facts.length === 100 || await db.prepare(`SELECT 1 FROM record_watch_events w WHERE ${pending} AND w.created_at<=? LIMIT 1`)
      .bind(new Date(now).toISOString()).first()) return
    const local = localParts(now, workspace.timezone)
    const due = await db.prepare(`SELECT DISTINCT digest_date,operator_id FROM record_watch_events
      WHERE notification_id IS NULL AND digest_date IS NOT NULL AND watch_ids<>'[]' AND (digest_date<? OR digest_date=? AND ?)
      ORDER BY digest_date,operator_id LIMIT 25`).bind(local.date, local.date, Number(local.minute >= digestMinute))
      .all<{ digest_date: string; operator_id: string }>()
    for (const row of due.results) await retryOnNextTick(() => digest(row.operator_id, row.digest_date, now))
  } }
}
