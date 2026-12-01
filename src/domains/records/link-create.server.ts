import { z } from 'zod'
import type { CommandInput, Ref } from '../../contracts/primitives'
import { canonicalHash } from '../admission/canonical'
import { AdmissionError } from '../admission/errors'
import type { AdmissionPlan } from '../admission/ports'
import { AuthorityError } from '../authority/errors'
import type { PolicyScope, RequestContext } from '../authority/ports'
import type { RecordActionDependencies } from './actions.server'
import { RECORD_SCHEMA_ENTITY_ID, type EntitySchema, type Field, type RecordRow } from './contracts'
import type { EntityDescriptor } from './descriptors.server'
import { cellValueSchema, idSchema, refSchema } from './validators'

const action = 'record.create-linked'
export const linkCreateInput = z.object({
  ref: refSchema, fieldId: idSchema, values: z.record(idSchema, cellValueSchema),
  changes: z.record(idSchema, cellValueSchema).optional(),
}).strict()

type Dependencies = Pick<RecordActionDependencies, 'policy' | 'descriptors' | 'reader' | 'writer'>

function linkCanBeEdited(source: EntityDescriptor, field: Field, scope: PolicyScope) {
  return field.relation?.ownerAppId === source.schema.appId && field.linkPicker?.allowCreate !== false &&
    !field.readOnly && source.writePolicy?.patch !== false && !source.writePolicy?.protectedFieldIds?.includes(field.id) &&
    scope.discoverableRelations.includes(field.id) && scope.writableFieldIds.includes(field.id)
}

export async function pickerCreateFields(ctx: RequestContext, deps: Dependencies, source: EntityDescriptor, own: PolicyScope, field: Field, target: EntityDescriptor, scope: PolicyScope, schema: EntitySchema, recordId: string) {
  if (!linkCanBeEdited(source, field, own) || target.writePolicy?.create === false || !scope.createFieldGroups?.length) return
  const writable = target.schema.fields.filter(item => item.type !== 'computed' && !item.readOnly &&
    !target.writePolicy?.protectedFieldIds?.includes(item.id) && scope.writableFieldIds.includes(item.id))
  // Files are uploaded separately and need an existing subject. A required file without
  // a default makes this table unsuitable for an in-picker form.
  const visible = writable.filter(item => item.type !== 'attachment' && schema.fields.some(readable => readable.id === item.id))
  const required = target.schema.fields.filter(item => item.required && item.type !== 'computed')
  const defaults = target.schema.fields.filter(item => item.defaultValue !== undefined && !item.readOnly && scope.writableFieldIds.includes(item.id))
  if (defaults.some(item => !writable.includes(item))) return
  const groups = scope.createFieldGroups
    .filter(ids => defaults.every(item => ids.includes(item.id)))
    .map(ids => visible.filter(item => ids.includes(item.id)))
    .filter(fields => required.every(item => fields.includes(item) || defaults.includes(item)))
    .sort((a, b) => b.length - a.length)
  const fields = groups[0]
  if (!fields?.length) return
  const ref = { appId: source.schema.appId, entityId: source.schema.id, recordId }
  const row = await deps.reader.raw(ctx, own, ref)
  if (!row) return
  try {
    const permit = await deps.policy.authorize(ctx, {
      appId: ref.appId, action: 'record.patch', expected: [{ ref, version: Number(row[source.versionColumn]) }],
      fieldIds: [field.id], cost: [], inputHash: '',
    })
    return { fieldIds: fields.map(item => item.id), guards: permit.guards }
  } catch (error) {
    if (error instanceof AuthorityError && error.status === 403) return
    throw error
  }
}

export function createLinkedRecordPreparer({ policy, descriptors, writer }: Dependencies) {
  return async (ctx: RequestContext, command: CommandInput<z.infer<typeof linkCreateInput>>): Promise<AdmissionPlan<RecordRow>> => {
    const { ref, fieldId, values, changes = {} } = command.input
    const { appId, entityId } = ref
    const source = descriptors.get(appId, entityId), field = source.fields.get(fieldId)?.field
    const sourceScope = await policy.scope(ctx, { appId, entityId, purpose: 'read' })
    if (field?.type !== 'relation' || !field.relation || !linkCanBeEdited(source, field, sourceScope))
      throw new AdmissionError('forbidden', 'Creating a record through this linked field is unavailable.')
    if (Object.hasOwn(changes, fieldId)) throw new AdmissionError('validation', 'The new record supplies the linked field value.')
    const matches = (candidate: Ref) => command.expected.find(e => e.ref.appId === candidate.appId && e.ref.entityId === candidate.entityId && e.ref.recordId === candidate.recordId)
    const expected = matches(ref)
    if (!expected) throw new AdmissionError('validation', 'Current expected record version is required.')
    const target = descriptors.get(appId, field.relation.entityId), targetId = target.schema.id
    const targetVersion = matches({ appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: targetId })?.version
    if (targetVersion !== target.schema.version) throw new AdmissionError('schema_conflict', 'Current linked table schema version is required.')

    const hash = await canonicalHash({ action, input: command.input, expected: command.expected, controlEpoch: command.controlEpoch ?? null })
    const authorization = { appId, cost: [], inputHash: hash, commandId: command.commandId }
    const patchPermit = await policy.authorize(ctx, {
      ...authorization, action: 'record.patch', expected: [expected], fieldIds: [...Object.keys(changes), fieldId],
    })
    const targetScope = await policy.scope(ctx, { appId, entityId: targetId, purpose: 'read' })
    const create = await writer.prepareCreate(ctx, targetScope, values)
    const insertion = create.mutations[0]
    if (insertion?.kind !== 'insert' || insertion.table !== target.table) throw new Error('Linked record insertion is missing.')
    const createPermit = await policy.authorize(ctx, {
      ...authorization, action: 'record.create', expected: [], targetEntityId: targetId,
      proposedRows: [{ entityId: targetId, row: insertion.row }], fieldIds: create.audit.flatMap(fact => fact.changes.map(change => change.fieldId)),
    })
    const patch = await writer.prepareLinkToNewRecord(ctx, sourceScope, { ref, expectedVersion: expected.version, changes }, fieldId, create.next.ref)
    return {
      commandId: command.commandId, action, appId, canonicalInputHash: hash,
      permit: { ...patchPermit, action, validUntil: [patchPermit.validUntil, createPermit.validUntil].sort()[0]! },
      guards: [...patch.guards, ...create.guards, ...createPermit.guards],
      mutations: [...create.mutations, ...patch.mutations, ...createPermit.reservationMutations],
      audit: [...create.audit, ...patch.audit], events: [], outbox: [], committedResult: patch.next,
      changed: [create.next, patch.next].map(row => ({ ref: row.ref, version: row.version })),
    }
  }
}
