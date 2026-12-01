import type {CommandInput} from '../../../contracts/primitives'
import {createUlid} from '../../../core/shared/ids'
import {AdmissionError} from '../../admission/errors'
import {and, eq, registerTable} from '../../admission/sql.server'
import type {SqlMutation} from '../../admission/ports'
import type {PolicyPort, PolicyScope, RequestContext} from '../../authority/ports'
import {schemaGuard} from '../change.server'
import {RECORD_SCHEMA_ENTITY_ID} from '../contracts'
import type {DescriptorRegistry, EntityDescriptor} from '../descriptors.server'
import {baseAccess} from '../manual/base-access.server'
import {assertGuards} from '../fence.server'
import {approvalQueueDefinition, queueReferencedFields,
  type ApprovalQueueConfiguration, type ApprovalQueueDefinition} from './definition'
import {validateQueueFields} from './validation'

export const queueTable = registerTable('record_approval_queues', [
  'id', 'app_id', 'entity_id', 'version', 'definition_json', 'created_at', 'updated_at',
])
type StoredQueue = {id: string; version: number; definition_json: string; created_at: string; updated_at: string}
export type QueueCoordinates = {appId: string; entityId: string}
export type QueueSave = QueueCoordinates & {id?: string; version?: number; definition: ApprovalQueueDefinition}

function configuration(row: StoredQueue): ApprovalQueueConfiguration {
  return {
    id: row.id, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
    definition: approvalQueueDefinition.parse(JSON.parse(row.definition_json)),
  }
}

export function queueDenied(error: unknown) {
  return error instanceof Error && 'code' in error &&
    ['forbidden', 'not_found', 'grant_expired', 'grant_revoked', 'separation_of_duties', 'budget_exhausted'].includes(String(error.code))
}

function validateDefinition(definition: ApprovalQueueDefinition, descriptor: EntityDescriptor, scope: PolicyScope) {
  if (queueReferencedFields(definition).some(id => !scope.readableFieldIds.includes(id)))
    throw new AdmissionError('validation', 'Choose fields available in this table.')
  for (const action of definition.actions) {
    for (const id of Object.keys(action.changes)) {
      if (!scope.writableFieldIds.includes(id) ||
          descriptor.writePolicy?.patch === false || descriptor.writePolicy?.protectedFieldIds?.includes(id))
        throw new AdmissionError('forbidden', 'An action field is not writable.')
    }
  }
  try { validateQueueFields(definition, descriptor.schema.fields) }
  catch (error) {
    if (!(error instanceof Error)) throw error
    throw new AdmissionError('validation', error.message)
  }
}

export function createQueueConfigurations(db: D1Database, policy: PolicyPort, descriptors: DescriptorRegistry) {
  async function author(ctx: RequestContext, {appId}: QueueCoordinates, inputHash = '0'.repeat(64), commandId?: string) {
    const access = await baseAccess(db, ctx, appId)
    if (access && !access.canAdopt)
      throw new AdmissionError('forbidden', 'Only base owners and creators can configure approval queues.')
    const permit = await policy.authorize(ctx, {
      appId, action: 'release.adopt', targetEntityId: RECORD_SCHEMA_ENTITY_ID, expected: [], cost: [], inputHash, commandId,
    })
    return {permit, guards: access?.guards ?? []}
  }
  async function read({appId, entityId}: QueueCoordinates, id: string) {
    const row = await db.prepare('SELECT * FROM record_approval_queues WHERE app_id=? AND entity_id=? AND id=?')
      .bind(appId, entityId, id).first<StoredQueue>()
    if (!row) throw new AdmissionError('not_found', 'Approval queue not found.')
    return configuration(row)
  }
  async function list(ctx: RequestContext, coordinates: QueueCoordinates) {
    const {appId, entityId} = coordinates
    const scope = await policy.scope(ctx, {appId, entityId, purpose: 'read'})
    const authorAccess = await author(ctx, coordinates).catch(error => {
      if (queueDenied(error)) return null
      throw error
    })
    const canConfigure = authorAccess !== null
    const rows = (await db.prepare('SELECT * FROM record_approval_queues WHERE app_id=? AND entity_id=? ORDER BY id')
      .bind(appId, entityId).all<StoredQueue>()).results
    const readable = (id?: string) => !id || scope.readableFieldIds.includes(id)
    const items = rows.map(configuration)
      .filter(({definition}) => [definition.condition?.fieldId, definition.viewerFieldId].every(readable))
      .map(({id, version, definition}) => {
        const editable = canConfigure && queueReferencedFields(definition).every(readable)
        return {id, version, name: definition.name, ...(editable ? {configuration: definition} : {})}
      })
    await assertGuards(db, [...scope.currentAuthorityGuards, ...authorAccess?.guards ?? [], ...authorAccess?.permit.guards ?? []])
    return {canConfigure, items}
  }
  async function prepare(ctx: RequestContext, command: CommandInput<QueueSave>, hash: string) {
    const {appId, entityId, id, version, definition} = command.input
    const {permit, guards} = await author(ctx, command.input, hash, command.commandId)
    const descriptor = descriptors.get(appId, entityId)
    const scope = await policy.scope(ctx, {appId, entityId, purpose: 'read'})
    const expected = command.expected.find(({ref}) =>
      ref.appId === appId && ref.entityId === RECORD_SCHEMA_ENTITY_ID && ref.recordId === entityId)
    if (expected?.version !== descriptor.schema.version)
      throw new AdmissionError('schema_conflict', 'Reload the current table schema before saving the queue.')
    validateDefinition(definition, descriptor, scope)
    const old = id ? await read(command.input, id) : null
    if (old && old.version !== version)
      throw new AdmissionError('version_conflict', 'This queue changed. Reload it before editing.', old.version)
    const next = {id: old?.id ?? createUlid(), version: (old?.version ?? 0) + 1}
    const set = {version: next.version, definition_json: JSON.stringify(definition), updated_at: ctx.now}
    const mutation: SqlMutation = old
      ? {kind: 'update', table: queueTable, set, where: and(eq(queueTable, 'id', old.id), eq(queueTable, 'version', old.version)), expectedRows: 1}
      : {kind: 'insert', table: queueTable, row: {...set, id: next.id, app_id: appId, entity_id: entityId, created_at: ctx.now}}
    return {next, permit, guards: [...guards, ...scope.currentAuthorityGuards, schemaGuard(descriptor)], mutation}
  }
  return {read, list, prepare}
}
