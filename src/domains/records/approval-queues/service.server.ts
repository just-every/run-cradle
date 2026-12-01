import type {Ref, RevisionRef} from '../../../contracts/primitives'
import {AdmissionError} from '../../admission/errors'
import {and, eq, exists, identifier, trustedPredicate} from '../../admission/sql.server'
import type {PolicyPort, RequestContext} from '../../authority/ports'
import type {createRecordReader} from '../query.server'
import type {DescriptorRegistry} from '../descriptors.server'
import type {Filter, RecordRow} from '../contracts'
import {compileFilter} from '../filter.server'
import {assertGuards} from '../fence.server'
import {validateCell} from '../validators'
import {createQueueConfigurations, queueDenied, queueTable, type QueueCoordinates} from './configuration.server'
import {queueActionField, queueConditionField, queueFieldIds, queueTitleField, type ApprovalQueueAction} from './definition'

export function createApprovalQueues(db: D1Database, policy: PolicyPort, descriptors: DescriptorRegistry,
                                     reader: ReturnType<typeof createRecordReader>) {
  const configurations = createQueueConfigurations(db, policy, descriptors)

  async function current(ctx: RequestContext, coordinates: QueueCoordinates, queueId: string) {
    const scope = await policy.scope(ctx, {...coordinates, purpose: 'read'})
    const queue = await configurations.read(coordinates, queueId)
    const descriptor = descriptors.get(coordinates.appId, coordinates.entityId)
    const {definition} = queue
    const filters: Filter[] = []
    if (definition.condition) {
      const {fieldId, value} = definition.condition
      const field = descriptor.fields.get(fieldId)?.field
      if (!field || !queueConditionField(field))
        throw new AdmissionError('schema_conflict', 'The queue condition field changed. Edit the queue to continue.')
      filters.push({kind: 'condition', fieldId, op: 'eq', value})
    }
    if (definition.viewerFieldId) {
      if (descriptor.fields.get(definition.viewerFieldId)?.field.type !== 'person')
        throw new AdmissionError('schema_conflict', 'The queue approver field changed. Edit the queue to continue.')
      if (!ctx.principal.humanId)
        throw new AdmissionError('forbidden', 'This queue requires a signed-in person.')
      filters.push({kind: 'condition', fieldId: definition.viewerFieldId, op: 'eq', value: ctx.principal.humanId})
    }
    if (filters.some(filter => filter.kind === 'condition' && !scope.readableFieldIds.includes(filter.fieldId)))
      throw new AdmissionError('forbidden', 'This queue uses fields outside your read access.')
    const predicate = and(
      compileFilter(descriptor, scope, {kind: 'all', conditions: filters}, ctx.now),
      trustedPredicate(`${identifier(descriptor.lifecycleColumn)} NOT IN ('archived','deleted')`),
    )
    const identity = exists(queueTable, and(eq(queueTable, 'app_id', coordinates.appId),
      eq(queueTable, 'entity_id', coordinates.entityId), eq(queueTable, 'id', queue.id), eq(queueTable, 'version', queue.version)))
    const restricted = {
      ...scope,
      unrestrictedRows: false,
      rowPredicate: and(scope.rowPredicate, predicate, identity),
      cursorPredicate: and(scope.cursorPredicate ?? scope.rowPredicate, predicate, identity),
    }
    const fields = queueFieldIds(definition).filter(id => scope.readableFieldIds.includes(id) && descriptor.fields.has(id))
    const title = descriptor.fields.get(definition.titleFieldId)?.field
    const titleFieldId = title && queueTitleField(title) ? title.id : ''

    return {queue, descriptor, scope, restricted, fields, titleFieldId, identity}
  }

  function requireSession(ctx: RequestContext) {
    if (ctx.principal.kind !== 'human' || !ctx.principal.sessionId || ctx.principal.credentialId)
      throw new AdmissionError('forbidden', 'A current operator session is required to run an approval action.')
  }

  async function permits(ctx: RequestContext, target: Awaited<ReturnType<typeof current>>, action: ApprovalQueueAction,
                         expected: RevisionRef, inputHash = '0'.repeat(64), commandId?: string) {
    requireSession(ctx)
    const {descriptor, scope} = target
    const fieldIds = Object.keys(action.changes)
    for (const [id, value] of Object.entries(action.changes)) {
      const field = descriptor.fields.get(id)?.field
      if (!field || !queueActionField(field) || !scope.writableFieldIds.includes(id) ||
          descriptor.writePolicy?.patch === false || descriptor.writePolicy?.protectedFieldIds?.includes(id))
        throw new AdmissionError('forbidden', 'You do not have permission to update this action’s fields.')
      validateCell(field, value)
    }
    const base = {appId: expected.ref.appId, expected: [expected], cost: [], inputHash, commandId}
    const [permit, patch] = await Promise.all([
      policy.authorize(ctx, {...base, action: 'approval-queue.run', fieldIds}),
      policy.authorize(ctx, {...base, action: 'record.patch', fieldIds}),
    ])
    return {permit, patch, commentRequest: base}
  }

  async function detail(ctx: RequestContext, ref: Ref, queueId: string) {
    const target = await current(ctx, ref, queueId)
    const row = await reader.raw(ctx, target.restricted, ref)
    if (!row) throw new AdmissionError('not_found', 'Record not found in this approval queue.')
    const record = await reader.render(ctx, target.restricted, target.descriptor, row, target.fields)
    const actions = await Promise.all(target.queue.definition.actions.map(async action => {
      try {
        const {commentRequest} = await permits(ctx, target, action, {ref, version: record.version})
        await policy.authorize(ctx, {...commentRequest, action: 'comment.add'})
        return {id: action.id, label: action.label, enabled: true}
      } catch (error) {
        if (!queueDenied(error) && !(error instanceof Error && ('issues' in error || 'code' in error && error.code === 'validation')))
          throw error
        return {id: action.id, label: action.label, enabled: false}
      }
    }))
    await assertGuards(db, [...target.scope.currentAuthorityGuards, target.identity])
    return {record: projectQueueRecord(record), actions, version: target.queue.version}
  }

  return {
    configurations, current, detail, permits,
    matches: (ctx: RequestContext, target: Awaited<ReturnType<typeof current>>, ref: Ref) => reader.raw(ctx, target.restricted, ref),
    async records(ctx: RequestContext, coordinates: QueueCoordinates, id: string, cursor?: string) {
      const {restricted, fields, titleFieldId, identity} = await current(ctx, coordinates, id)
      const page = await reader.query(ctx, restricted, {fields: fields.includes(titleFieldId) ? [titleFieldId] : [], limit: 50, cursor})
      await assertGuards(db, [...restricted.currentAuthorityGuards, identity])
      return {...page, items: page.items.map(projectQueueRecord), titleFieldId}
    },
  }
}

function projectQueueRecord({allowedActions: _actions, ...record}: RecordRow) {
  return record
}
export type QueueDetail = Awaited<ReturnType<ReturnType<typeof createApprovalQueues>['detail']>>
export type QueueRecords = Awaited<ReturnType<ReturnType<typeof createApprovalQueues>['records']>>
