import type { PolicyPort, PolicyScope, RequestContext } from '../authority/ports'
import type { Ref } from '../../contracts/primitives'
import { AdmissionError } from '../admission/errors'
import { and, eq, identifier, trustedPredicate } from '../admission/sql.server'
import type { SqlPredicate } from '../admission/ports'
import { visibleCalculationSchema } from './calculation-visibility.server'
import type { ListBranch, ListLevel, Query, View } from './contracts'
import type { DescriptorRegistry, EntityDescriptor } from './descriptors.server'
import { pruneFilter } from './metadata-schema'
import { filterFields } from './filter.server'
import { validListSequence } from './list-view-schema'
import type { createRecordReader } from './query.server'

function unavailable(error: unknown) {
  return error instanceof Error && 'code' in error && ['not_found', 'forbidden', 'grant_expired', 'grant_revoked'].includes(String(error.code))
}

function restrict(scope: PolicyScope, restriction: SqlPredicate): PolicyScope {
  return { ...scope, rowPredicate: and(scope.rowPredicate, restriction), cursorPredicate: and(scope.cursorPredicate ?? scope.rowPredicate, restriction) }
}

export function listRootScope(view: View | null, scope: PolicyScope, descriptor: EntityDescriptor) {
  const level = view?.display === 'list' ? view.listLevels?.[0] : undefined
  if (!level || level.entityId !== view?.entityId) return scope
  const storage = descriptor.fields.get(level.parentFieldId)
  if (!storage || !scope.readableFieldIds.includes(level.parentFieldId) || !scope.discoverableRelations.includes(level.parentFieldId)) {
    throw new AdmissionError('forbidden', 'List parent link is unavailable')
  }
  return restrict(scope, trustedPredicate(`${identifier(descriptor.table.tableId)}.${identifier(storage.column)} IS NULL`))
}

export function createListViews(descriptors: DescriptorRegistry, policy: PolicyPort, reader: ReturnType<typeof createRecordReader>) {
  function link(appId: string, level: ListLevel, parentEntityId: string) {
    const descriptor = descriptors.list(appId).find(item => item.schema.id === level.entityId)
    const storage = descriptor?.fields.get(level.parentFieldId)
    const relation = storage?.field.relation
    if (!descriptor || !storage?.column || storage.join || storage.field.type !== 'relation' ||
      relation?.ownerAppId !== appId || relation.entityId !== parentEntityId || relation.cardinality !== 'one') return null
    return { descriptor, storage }
  }

  function currentSchema(view: View): View {
    if (view.display !== 'list' || !view.listLevels) return view
    const listLevels: ListLevel[] = []
    let parent = view.entityId
    for (const level of view.listLevels) {
      const entry = link(view.appId, level, parent)
      if (!entry) break
      const { schema } = entry.descriptor
      const has = (id: string) => entry.descriptor.fields.has(id)
      listLevels.push({
        ...level,
        titleFieldId: has(level.titleFieldId) ? level.titleFieldId : schema.primaryFieldId ?? schema.fields[0]!.id,
        fields: level.fields.filter(has),
        sort: level.sort.filter(item => has(item.fieldId)),
        filter: pruneFilter(level.filter, has) ?? { kind: 'all', conditions: [] },
      })
      parent = level.entityId
    }
    if (listLevels.length) return { ...view, listLevels }
    const { listLevels: _removed, ...root } = view
    return { ...root, display: 'grid' }
  }

  async function resolve(ctx: RequestContext, appId: string, level: ListLevel, parentEntityId: string) {
    const entry = link(appId, level, parentEntityId)
    if (!entry) throw new AdmissionError('validation', 'Each List level needs a single linked-record field pointing to the preceding table')
    const scope = await policy.scope(ctx, { appId, entityId: level.entityId, purpose: 'read' })
    if (!scope.discoverableRelations.includes(level.parentFieldId)) throw new AdmissionError('forbidden', 'List level is unavailable')
    return { ...entry, scope }
  }

  async function check(ctx: RequestContext, view: Pick<View, 'appId' | 'entityId' | 'display' | 'listLevels'>, reading: boolean) {
    if (view.display !== 'list') {
      if (view.listLevels) throw new AdmissionError('validation', 'Child levels require a List view')
      return {}
    }
    if (!view.listLevels || !reading && !view.listLevels.length) throw new AdmissionError('validation', 'Choose at least one child level')
    if (view.listLevels.length && !validListSequence(view.entityId, view.listLevels)) throw new AdmissionError('validation', 'Use distinct linked tables or one self-linked parent field throughout the List')
    const listLevels: ListLevel[] = []
    const scopes: PolicyScope[] = []
    const hierarchy = view.listLevels[0]?.entityId === view.entityId
    let parentEntityId = view.entityId
    for (const level of view.listLevels) {
      try {
        const { descriptor, scope } = await resolve(ctx, view.appId, level, parentEntityId)
        if (!scope.readableFieldIds.includes(level.parentFieldId)) throw new AdmissionError('forbidden', 'List parent link is unavailable')
        const readable = (id: string) => descriptor.fields.has(id) && scope.readableFieldIds.includes(id)
        if (![level.titleFieldId, ...filterFields(level.filter), ...level.sort.map(item => item.fieldId), ...(!reading ? level.fields : [])].every(readable)) {
          throw new AdmissionError('forbidden', 'List level references an unavailable field')
        }
        listLevels.push({ ...level, fields: level.fields.filter(readable) })
        scopes.push(scope)
      } catch (error) {
        // A missing table, forbidden field or removed parent link cuts off that branch for this viewer.
        if (reading && (!hierarchy || listLevels.length) && (unavailable(error) || error instanceof AdmissionError && error.code === 'validation')) break
        throw error
      }
      parentEntityId = level.entityId
    }
    return { listLevels, scopes }
  }

  function writable(descriptor: EntityDescriptor, scope: PolicyScope, fieldId: string) {
    return !descriptor.fields.get(fieldId)?.field.readOnly && !descriptor.writePolicy?.protectedFieldIds?.includes(fieldId) && scope.writableFieldIds.includes(fieldId)
  }

  async function children(ctx: RequestContext, view: View, parentId: string, index: number) {
    const level = view.listLevels![index]!
    const entry = await resolve(ctx, view.appId, level, view.listLevels![index - 1]?.entityId ?? view.entityId)
    const edge = trustedPredicate(`${identifier(entry.descriptor.table.tableId)}.${identifier(entry.storage.column)}=?`, [parentId])
    return { descriptor: entry.descriptor, scope: restrict(entry.scope, edge), level }
  }

  async function visiblePath(ctx: RequestContext, view: View, path: string[]) {
    const root = descriptors.get(view.appId, view.entityId)
    const rootScope = listRootScope(view, await policy.scope(ctx, { appId: view.appId, entityId: view.entityId, purpose: 'read' }), root)
    const scopes: PolicyScope[] = []
    for (const [index, rowId] of path.entries()) {
      const { descriptor, scope, filter } = index === 0 ? { descriptor: root, scope: rootScope, filter: view.filter } :
        await children(ctx, view, path[index - 1]!, index - 1).then(entry => ({ ...entry, filter: entry.level.filter }))
      const selected = await reader.query(ctx, restrict(scope, eq(descriptor.table, descriptor.idColumn, rowId)), { filter, fields: [], limit: 1 })
      if (!selected.items.length) throw new AdmissionError('not_found', 'List branch not found')
      scopes.push(scope)
    }
    return scopes
  }

  async function prepareMove(ctx: RequestContext, view: View, ref: Ref, source: string[], destination: string[]) {
    const levels = view.listLevels ?? []
    const fieldId = levels[0]?.parentFieldId
    if (view.display !== 'list' || !fieldId || levels[0]?.entityId !== view.entityId || ref.appId !== view.appId || ref.entityId !== view.entityId || source.at(-1) !== ref.recordId || source.length > levels.length + 1 || destination.length > levels.length) {
      throw new AdmissionError('not_found', 'List branch not found')
    }
    const revision = await reader.revision()
    const sourceScopes = await visiblePath(ctx, view, source)
    const targetScopes = destination.length ? await visiblePath(ctx, view, destination) : []
    if (destination.includes(ref.recordId)) throw new AdmissionError('validation', 'A record cannot move under itself or its descendants')
    const changes = { [fieldId]: destination.length ? { ...ref, recordId: destination.at(-1)! } : null }
    const guards = [...sourceScopes, ...targetScopes].flatMap(scope => scope.currentAuthorityGuards)
    guards.push(trustedPredicate("(SELECT COALESCE(MAX(rowid),0) FROM command_admissions WHERE state='committed')=?", [revision]))
    return { changes, guards }
  }

  async function branch(ctx: RequestContext, view: View, input: { path: string[]; cursor?: string }): Promise<ListBranch> {
    if (view.display !== 'list' || !view.listLevels || input.path.length > view.listLevels.length) throw new AdmissionError('not_found', 'List branch not found')
    const revision = await reader.revision()
    const scopes = await visiblePath(ctx, view, input.path)
    const { descriptor, level, scope } = await children(ctx, view, input.path.at(-1)!, input.path.length - 1)
    scopes.push(scope)
    const records = await reader.query(ctx, scope, {
      filter: level.filter, fields: [...new Set([level.titleFieldId, ...level.fields])], sort: level.sort, cursor: input.cursor, limit: 50,
    } satisfies Query)
    const { incomingRelations: _incoming, validationRules: _rules, ...schemaDefinition } = descriptor.schema
    const schema = await visibleCalculationSchema(ctx, {
      ...schemaDefinition,
      fields: descriptor.schema.fields.filter(f => scope.readableFieldIds.includes(f.id) || scope.writableFieldIds.includes(f.id))
        .map(f => ({ ...f, readOnly: !writable(descriptor, scope, f.id) })),
    }, scope, descriptors, policy)
    let canCreate = false
    const canWriteParent = writable(descriptor, scope, level.parentFieldId)
    if (canWriteParent && descriptor.writePolicy?.create !== false) {
      try {
        await policy.authorize(ctx, { appId: view.appId, targetEntityId: level.entityId, action: 'record.create', expected: [], fieldIds: [level.parentFieldId], cost: [], inputHash: '0'.repeat(64) })
        canCreate = true
      } catch (error) {
        if (!unavailable(error)) throw error
      }
    }
    await Promise.all(scopes.map(current => reader.assertScope(ctx, current)))
    if (await reader.revision() !== revision) throw new AdmissionError('stale_cursor', 'Records changed during the List query. Refresh this branch.')
    return { schema, records, canCreate, canMove: canWriteParent && descriptor.writePolicy?.patch !== false }
  }

  return { check, branch, currentSchema, prepareMove }
}
