import { and, identifier, trustedPredicate } from '../admission/sql.server'
import { bindExpression } from '../admission/batch.server'
import { canonical } from '../admission/canonical'
import type { SqlPredicate } from '../admission/ports'
import type { EntityDescriptor } from '../records/descriptors.server'
import { liveRecord } from '../records/trash/authority.server'
import type { AccessPreviewChange, AccessPreviewResult } from './access-preview'
import type { Policy } from './contracts'
import type { RequestContext } from './ports'
import { evaluateReadPolicy } from './read-policy.server'
import type { PolicyEntity } from './scope.server'

export async function readAccessDiff(
  db: D1Database, ctx: RequestContext, descriptor: EntityDescriptor, entity: PolicyEntity,
  before: Policy['rules'], after: Policy['rules'], guards: readonly SqlPredicate[], cursor?: string,
): Promise<Omit<AccessPreviewResult, 'nextCursor'> & { nextRecordId: string | null }> {
  const { appId, id: entityId, primaryFieldId, fields } = descriptor.schema
  const current = evaluateReadPolicy(ctx, appId, entity, before, 'read')
  const draft = evaluateReadPolicy(ctx, appId, entity, after, 'read')
  const currentFields = fields.filter(field => current?.readableFieldIds.includes(field.id)).map(field => field.id)
  const draftFields = fields.filter(field => draft?.readableFieldIds.includes(field.id)).map(field => field.id)
  const changes = {
    gained: { gained: draftFields, lost: [] },
    lost: { gained: [], lost: currentFields },
    retained: {
      gained: draftFields.filter(id => !currentFields.includes(id)),
      lost: currentFields.filter(id => !draftFields.includes(id)),
    },
  }
  const fieldChange = changes.retained.gained.length > 0 || changes.retained.lost.length > 0
  const previous = current?.selection ?? trustedPredicate('0')
  const next = draft?.selection ?? trustedPredicate('0')
  const primary = primaryFieldId ? descriptor.fields.get(primaryFieldId) : undefined
  const label = primary?.field.type === 'text' && primary.column ? identifier(primary.column) : 'NULL'
  const id = identifier(entity.idColumn)
  const where = and(
    liveRecord(ctx, appId, entityId, entity.table, entity.idColumn),
    ...guards,
    ...(cursor ? [trustedPredicate(`${id}>?`, [cursor])] : []),
  )
  // Evaluate both predicates against the same row snapshot. CASE treats NULL as
  // a non-match, just as WHERE does for a normal record read.
  const sql = `
    WITH scope AS (
      SELECT ${id} AS id, ${label} AS label,
        CASE WHEN ${previous.sql} THEN 1 ELSE 0 END AS current_read,
        CASE WHEN ${next.sql} THEN 1 ELSE 0 END AS draft_read
      FROM ${identifier(entity.table)} WHERE ${where.sql}
    )
    SELECT id,label,CASE WHEN current_read=0 THEN 'gained' WHEN draft_read=0 THEN 'lost' ELSE 'retained' END AS change
    FROM scope
    WHERE current_read<>draft_read OR (current_read=1 AND draft_read=1 AND ?)
    ORDER BY id LIMIT 101
  `
  const bindings = [...previous.values, ...next.values, ...where.values, Number(fieldChange)]
  // Two valid read scopes can exceed D1's 100 bindings when evaluated together.
  const statement = bindings.length > 100
    ? db.prepare(bindExpression(sql, index => `json_extract(?1, '$[${index}]')`)).bind(canonical(bindings))
    : db.prepare(sql).bind(...bindings)
  const { results } = await statement.all<{ id: string; label: string | null; change: AccessPreviewChange }>()
  const rows = results.slice(0, 100)
  return { fields: changes, rows, nextRecordId: results.length > rows.length ? rows.at(-1)!.id : null }
}
