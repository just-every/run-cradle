import { erasureAdmissionGuard } from '../lifecycle/file-writes.server'
import { z } from 'zod'
import { idSchema } from '../../core/registry/validation'
import { createUlid } from '../../core/shared/ids'
import { readJsonBody } from '../../core/registry/body'
import { AdmissionError } from '../admission/errors'
import { and, identifier, trustedPredicate } from '../admission/sql.server'
import type { SqlPredicate } from '../admission/ports'
import type { RequestContext } from '../authority/ports'
import { assertGuards } from './fence.server'
import type { createRecordServices } from './service.server'
import type { WatchSettings, WatchTarget } from './watch-contracts'

const settings = z.object({ frequency: z.enum(['immediate', 'daily']).nullable() }).strict()

export function createRecordWatches(db: D1Database, services: ReturnType<typeof createRecordServices>) {
  async function authorize(ctx: RequestContext, appId: string, entityId: string, target: WatchTarget) {
    if (ctx.principal.kind !== 'human' || !ctx.principal.humanId || !ctx.principal.sessionId || !ctx.principal.baseSessionId || ctx.principal.credentialId)
      throw new AdmissionError('forbidden', 'A current operator session is required to watch records.')
    const operator = trustedPredicate(`EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)
      AND NOT EXISTS(SELECT 1 FROM authority_guests WHERE principal_id=?)`, [ctx.principal.humanId, ctx.principal.id])
    if (!await db.prepare(`SELECT 1 WHERE ${operator.sql}`).bind(...operator.values).first())
      throw new AdmissionError('forbidden', 'A current operator session is required to watch records.')
    const scope = await services.policy.scope(ctx, { appId, entityId, purpose: 'read' })
    const descriptor = services.descriptors.get(appId, entityId)
    const guards: SqlPredicate[] = [...scope.currentAuthorityGuards, operator, erasureAdmissionGuard(ctx.now),
      trustedPredicate("NOT EXISTS(SELECT 1 FROM record_trash WHERE app_id=? AND entity_id=? AND kind='table')", [appId, entityId]),
      trustedPredicate('NOT EXISTS(SELECT 1 FROM portability_fences WHERE name IN (\'restore\',\'snapshot\'))', []),
    ]
    if (target.kind === 'record') {
      const row = await services.reader.raw(ctx, scope, { appId, entityId, recordId: target.id })
      if (!row) throw new AdmissionError('not_found', 'Record not found')
      guards.push(trustedPredicate(`EXISTS(SELECT 1 FROM ${identifier(descriptor.table.tableId)}
        WHERE ${identifier(descriptor.idColumn)}=? AND (${scope.rowPredicate.sql}))`, [target.id, ...scope.rowPredicate.values]))
    }
    if (target.kind === 'view') {
      const view = await services.metadata.readView(ctx, target.id)
      if (view.appId !== appId || view.entityId !== entityId) throw new AdmissionError('not_found', 'View not found')
      guards.push(trustedPredicate("EXISTS(SELECT 1 FROM record_views WHERE id=? AND version=? AND visibility<>'deleted')", [view.id, view.version]))
    }
    await assertGuards(db, guards)
    return { operatorId: ctx.principal.humanId, guard: and(...guards) }
  }
  return async (ctx: RequestContext, request: Request, match: RegExpMatchArray): Promise<WatchSettings> => {
    const appId = idSchema.parse(match[1]), entityId = idSchema.parse(match[2])
    const target: WatchTarget = match[3] ? { kind: match[3] as 'view' | 'record', id: idSchema.parse(match[4]) } : { kind: 'table', id: entityId }
    const { operatorId, guard } = await authorize(ctx, appId, entityId, target)
    const key = [operatorId, appId, entityId, target.kind, target.id]
    const where = 'operator_id=? AND app_id=? AND entity_id=? AND target_kind=? AND target_id=?'
    if (request.method === 'GET') {
      const row = await db.prepare(`SELECT frequency FROM record_watches WHERE ${where} AND (${guard.sql})`)
        .bind(...key, ...guard.values).first<WatchSettings>()
      return { frequency: row?.frequency ?? null }
    }
    if (request.method !== 'POST') throw new AdmissionError('not_found', 'Unknown watch route')
    const { frequency } = settings.parse(await readJsonBody(request))
    if (frequency === null) {
      await db.prepare(`DELETE FROM record_watches WHERE ${where} AND (${guard.sql})`).bind(...key, ...guard.values).run()
      await assertGuards(db, [guard])
      return { frequency }
    }
    const row = await db.prepare(`INSERT INTO record_watches(id,operator_id,app_id,entity_id,target_kind,target_id,frequency,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard.sql}
      ON CONFLICT(operator_id,app_id,entity_id,target_kind,target_id) DO UPDATE SET frequency=excluded.frequency, updated_at=excluded.updated_at
      RETURNING frequency`).bind(createUlid(), ...key, frequency, ctx.now, ctx.now, ...guard.values).first<WatchSettings>()
    if (!row) throw new AdmissionError('version_conflict', 'Watch access changed. Reload the record or view.')
    return row
  }
}
