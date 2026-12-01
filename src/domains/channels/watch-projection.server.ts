import type { Ref } from '../../contracts/primitives'
import { and, identifier, trustedPredicate } from '../admission/sql.server'
import type { SqlPredicate } from '../admission/ports'
import { AdmissionError } from '../admission/errors'
import type { PolicyPort, RequestContext } from '../authority/ports'
import type { EntityRegistry } from '../authority/scope.server'
import { createPolicyPort, readOnlyContext } from '../authority/policy.server'
import { notificationReader } from '../authority/notification-reader.server'
import { assertGuards } from '../records/fence.server'

export const isWatchNotice = (kind: string) => kind === 'record-watch' || kind === 'record-watch-digest'
export const watchAccessLost = (error: unknown) => error instanceof Error && 'code' in error
  && ['forbidden', 'not_found', 'schema_conflict'].includes(String(error.code))

export const watchFacts = `SELECT w.event_id,w.operator_id,w.watch_ids,w.digest_date,w.created_at,
  a.subject_json,a.action,(
   SELECT json_group_array(json_extract(value,'$.fieldId')) FROM json_each(a.changes_json)
   WHERE json_extract(value,'$.before') IS NOT json_extract(value,'$.after')
  ) AS field_ids
  FROM record_watch_events w JOIN admission_audit a ON a.id=w.event_id`

export type WatchFact = {
  event_id: string; operator_id: string; watch_ids: string; digest_date: string | null; created_at: string
  subject_json: string; action: string; field_ids: string
}

export async function readableWatchChange(
  db: D1Database, policy: PolicyPort, entities: EntityRegistry, ctx: RequestContext, fact: WatchFact,
) {
  const ref = JSON.parse(fact.subject_json) as Ref | null
  if (!ref) return null
  const entity = entities.get(ref.appId, ref.entityId)
  if (!entity) return null
  try {
    const scope = await policy.scope(ctx, { ...ref, purpose: 'read' })
    const fields = JSON.parse(fact.field_ids) as string[]
    if (fact.action !== 'record.restore' && !fields.some(id => scope.readableFieldIds.includes(id))) return null
    const guard = and(
      trustedPredicate("NOT EXISTS(SELECT 1 FROM record_trash WHERE app_id=? AND entity_id=? AND kind='table')", [ref.appId, ref.entityId]),
      trustedPredicate(`EXISTS(SELECT 1 FROM ${identifier(entity.table)} WHERE ${identifier(entity.idColumn)}=? AND (${scope.rowPredicate.sql}))`,
        [ref.recordId, ...scope.rowPredicate.values]),
      trustedPredicate('EXISTS(SELECT 1 FROM admission_audit WHERE id=? AND subject_json=?)', [fact.event_id, fact.subject_json]),
    )
    if (!await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first()) return null
    const action = fact.action === 'record.create' ? 'Record created' : fact.action === 'record.restore' ? 'Record restored' : 'Record updated'
    const href = `/app/records/${encodeURIComponent(ref.appId)}/${encodeURIComponent(ref.entityId)}/${encodeURIComponent(ref.recordId)}`
    return { ref, scope, guard, item: { id: fact.event_id, at: fact.created_at, action, href } }
  } catch (error) {
    if (watchAccessLost(error)) return null
    throw error
  }
}

export async function projectWatchNotice(
  db: D1Database, policy: PolicyPort, entities: EntityRegistry, ctx: RequestContext, notificationId: string, operatorId: string, kind: string,
) {
  const rows = await db.prepare(`${watchFacts} WHERE w.notification_id=? AND w.operator_id=? ORDER BY w.created_at,w.event_id`)
    .bind(notificationId, operatorId).all<WatchFact>()
  const items = [], guards: SqlPredicate[] = []
  for (const row of rows.results) {
    const current = await readableWatchChange(db, policy, entities, ctx, row)
    if (current) {
      items.push(current.item)
      guards.push(current.guard)
    }
  }
  if (!items.length) return null
  await assertGuards(db, guards)
  return { items: kind === 'record-watch' ? items.slice(-1) : items, guards }
}

export async function watchMailProjection(
  db: D1Database, entities: EntityRegistry | undefined, ctx: RequestContext, appOrigin: string | undefined,
  notificationId: string, operatorId: string, kind: string,
) {
  if (!entities || !appOrigin) throw new AdmissionError('unconfigured', 'Watch mail requires the record registry and installation URL.')
  const reader = await notificationReader(db, ctx, operatorId)
  const projection = reader && await projectWatchNotice(db, createPolicyPort(db, entities), entities, readOnlyContext(reader), notificationId, operatorId, kind)
  if (!projection) throw new AdmissionError('forbidden', 'No watched changes remain readable by this recipient.')
  const body = projection.items.map(item => `${item.action} at ${item.at}: ${new URL(item.href, appOrigin).href}`).join('\n')
  // Keep the mail within transport limits. The inbox keeps all readable entries.
  const inbox = new URL(`/app/notifications#notification-${notificationId}`, appOrigin).href
  return { body: body.length > 60_000 ? `${projection.items.length} changes. Open the full digest: ${inbox}` : body, guards: projection.guards }
}
