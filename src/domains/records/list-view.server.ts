import type { PolicyPort, PolicyScope, RequestContext } from '../authority/ports'
import { AdmissionError } from '../admission/errors'
import { and, eq, identifier, trustedPredicate, type SqlPredicate } from '../admission/sql.server'
import { visibleCalculationSchema } from './calculation-visibility.server'
import type { ListBranch, ListLevel, Query, View } from './contracts'
import type { DescriptorRegistry, EntityDescriptor } from './descriptors.server'
import { filterFields } from './filter.server'
import type { createRecordReader } from './query.server'

function unavailable(error: unknown) {
  return error instanceof AdmissionError && ['not_found', 'forbidden', 'grant_expired', 'grant_revoked'].includes(error.code)
}

export function createListViews(descriptors: DescriptorRegistry, policy: PolicyPort, reader: ReturnType<typeof createRecordReader>) {
  async function resolve(ctx: RequestContext, appId: string, level: ListLevel, parentEntityId: string) {
    const descriptor = descriptors.list(appId).find(item => item.schema.id === level.entityId)
    if (!descriptor) throw new AdmissionError('not_found', 'List table is unavailable')
    const storage = descriptor.fields.get(level.parentFieldId)
    const relation = storage?.field.relation
    if (!storage?.column || storage.join || storage.field.type !== 'relation' || relation?.ownerAppId !== appId || relation.entityId !== parentEntityId || relation.cardinality !== 'one') {
      throw new AdmissionError('validation', 'Each List level needs a single linked-record field pointing to the preceding table')
    }
    const scope = await policy.scope(ctx, { appId, entityId: level.entityId, purpose: 'read' })
    if (!scope.discoverableRelations.includes(level.parentFieldId)) throw new AdmissionError('forbidden', 'List level is unavailable')
    return { descriptor, storage, scope }
  }

  async function check(ctx: RequestContext, view: Pick<View, 'appId' | 'entityId' | 'display' | 'listLevels'>, reading: boolean) {
    if (view.display !== 'list') {
      if (view.listLevels) throw new AdmissionError('validation', 'Child levels require a List view')
      return {}
    }
    if (!view.listLevels || !reading && !view.listLevels.length) throw new AdmissionError('validation', 'Choose at least one child level')
    const listLevels: ListLevel[] = []
    const scopes: PolicyScope[] = []
    const seen = new Set([view.entityId])
    let parentEntityId = view.entityId
    for (const level of view.listLevels) {
      if (seen.has(level.entityId)) throw new AdmissionError('validation', 'Each List level needs a different table')
      try {
        const { descriptor, scope } = await resolve(ctx, view.appId, level, parentEntityId)
        const readable = (id: string) => descriptor.fields.has(id) && scope.readableFieldIds.includes(id)
        if (![level.titleFieldId, ...filterFields(level.filter), ...level.sort.map(item => item.fieldId), ...(!reading ? level.fields : [])].every(readable)) {
          throw new AdmissionError('forbidden', 'List level references an unavailable field')
        }
        listLevels.push({ ...level, fields: level.fields.filter(readable) })
        scopes.push(scope)
      } catch (error) {
        // A missing table, forbidden field or removed parent link cuts off that branch for this viewer.
        if (reading && (unavailable(error) || error instanceof AdmissionError && error.code === 'validation')) break
        throw error
      }
      seen.add(level.entityId)
      parentEntityId = level.entityId
    }
    return { listLevels, scopes }
  }

  function restrict(scope: PolicyScope, restriction: SqlPredicate): PolicyScope {
    return { ...scope, rowPredicate: and(scope.rowPredicate, restriction), cursorPredicate: and(scope.cursorPredicate ?? scope.rowPredicate, restriction) }
  }

  function writable(descriptor: EntityDescriptor, scope: PolicyScope, fieldId: string) {
    return !descriptor.fields.get(fieldId)?.field.readOnly && !descriptor.writePolicy?.protectedFieldIds?.includes(fieldId) && scope.writableFieldIds.includes(fieldId)
  }

  async function branch(ctx: RequestContext, view: View, input: { path: string[]; cursor?: string }): Promise<ListBranch> {
    const { appId, entityId, listLevels } = view
    if (view.display !== 'list' || !listLevels || input.path.length > listLevels.length) throw new AdmissionError('not_found', 'List branch not found')
    const revision = await reader.revision()
    const root = descriptors.get(appId, entityId)
    const rootScope = await policy.scope(ctx, { appId, entityId, purpose: 'read' })
    const rootRow = await reader.query(ctx, restrict(rootScope, eq(root.table, root.idColumn, input.path[0]!)), { filter: view.filter, fields: [], limit: 1 })
    if (!rootRow.items.length) throw new AdmissionError('not_found', 'List branch not found')
    const scopes = [rootScope]
    let parentEntityId = entityId
    for (const [index, parentId] of input.path.entries()) {
      const level = listLevels[index]!
      const { descriptor, storage, scope } = await resolve(ctx, appId, level, parentEntityId)
      scopes.push(scope)
      const edge = trustedPredicate(`${identifier(descriptor.table.tableId)}.${identifier(storage.column)}=?`, [parentId])
      const next = input.path[index + 1]
      const query: Query = { filter: level.filter, fields: [] }
      if (next) {
        const selected = await reader.query(ctx, restrict(scope, and(edge, eq(descriptor.table, descriptor.idColumn, next))), { ...query, limit: 1 })
        if (!selected.items.length) throw new AdmissionError('not_found', 'List branch not found')
        parentEntityId = level.entityId
        continue
      }
      const records = await reader.query(ctx, restrict(scope, edge), {
        ...query, fields: [...new Set([level.titleFieldId, ...level.fields])], sort: level.sort, cursor: input.cursor, limit: 50,
      })
      const schema = await visibleCalculationSchema(ctx, {
        ...descriptor.schema,
        fields: descriptor.schema.fields.filter(f => scope.readableFieldIds.includes(f.id) || scope.writableFieldIds.includes(f.id))
          .map(f => ({ ...f, readOnly: !writable(descriptor, scope, f.id) })),
      }, scope, descriptors, policy)
      let canCreate = false
      const canWriteParent = writable(descriptor, scope, level.parentFieldId)
      if (canWriteParent && descriptor.writePolicy?.create !== false) {
        try {
          await policy.authorize(ctx, { appId, targetEntityId: level.entityId, action: 'record.create', expected: [], fieldIds: [level.parentFieldId], cost: [], inputHash: '0'.repeat(64) })
          canCreate = true
        } catch (error) {
          if (!unavailable(error)) throw error
        }
      }
      await Promise.all(scopes.map(current => reader.assertScope(ctx, current)))
      if (await reader.revision() !== revision) throw new AdmissionError('stale_cursor', 'Records changed during the List query. Refresh this branch.')
      return { schema, records, canCreate, canMove: canWriteParent && descriptor.writePolicy?.patch !== false }
    }
    throw new AdmissionError('not_found', 'List branch not found')
  }

  return { check, branch }
}
