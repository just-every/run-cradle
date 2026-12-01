import type { CommandInput, Ref, RevisionRef } from '../../contracts/primitives'
import { canonicalHash } from '../admission/canonical'
import { AdmissionError } from '../admission/errors'
import type { AdmissionPlan } from '../admission/ports'
import type { AuthorizationRequest, PolicyPort, PolicyScope, RequestContext } from '../authority/ports'
import type { createRecordWriter } from './change.server'
import { RECORD_SCHEMA_ENTITY_ID, type RecordRow } from './contracts'
import type { DescriptorRegistry, EntityDescriptor } from './descriptors.server'
import { isRecordButtonTarget, recordButtonAction, type RecordButton, type RecordButtonDefinition } from './record-button'

type RunInput = { ref: Ref; buttonId: string; confirmed: boolean }
type Target = Pick<AuthorizationRequest, 'appId' | 'targetEntityId' | 'fieldIds' | 'cost' | 'inputHash' | 'commandId'>

function canTarget(ctx: RequestContext, scope: PolicyScope, descriptor: EntityDescriptor, button: RecordButtonDefinition) {
  const field = descriptor.fields.get(button.fieldId)?.field
  return ctx.principal.kind === 'human' && !!ctx.principal.sessionId && !ctx.principal.credentialId &&
    !ctx.principal.delegationGrant && !!field && isRecordButtonTarget(field) &&
    descriptor.writePolicy?.patch !== false && !descriptor.writePolicy?.protectedFieldIds?.includes(field.id) &&
    scope.readableFieldIds.includes(field.id) && scope.writableFieldIds.includes(field.id)
}

async function authorizeButton(policy: PolicyPort, ctx: RequestContext, target: Target, expected: RevisionRef[]) {
  const request = { ...target, expected }
  const patch = await policy.authorize(ctx, { ...request, action: 'record.patch' })
  const permit = await policy.authorize(ctx, { ...request, action: recordButtonAction })
  return { patch, permit }
}

export function createRecordButtonPreparer({ policy, descriptors, writer }: {
  policy: PolicyPort
  descriptors: DescriptorRegistry
  writer: ReturnType<typeof createRecordWriter>
}) {
  return async (ctx: RequestContext, command: CommandInput<RunInput>): Promise<AdmissionPlan<RecordRow>> => {
    const { ref, buttonId, confirmed } = command.input
    const { appId, entityId, recordId } = ref
    const scope = await policy.scope(ctx, { appId, entityId, purpose: 'read' })
    const descriptor = descriptors.get(appId, entityId)
    const button = descriptor.schema.recordButtons?.find(item => item.id === buttonId && scope.readableFieldIds.includes(item.fieldId))
    if (!button) throw new AdmissionError('not_found', 'This button is unavailable in the record table.')
    if (!canTarget(ctx, scope, descriptor, button)) throw new AdmissionError('forbidden', 'Current authority does not permit this button.')
    const row = command.expected.find(item => item.ref.appId === appId && item.ref.entityId === entityId && item.ref.recordId === recordId)
    if (!row) throw new AdmissionError('validation', 'Current record version is required.')
    const schema = command.expected.find(item => item.ref.appId === appId && item.ref.entityId === RECORD_SCHEMA_ENTITY_ID && item.ref.recordId === entityId)
    if (schema?.version !== descriptor.schema.version) throw new AdmissionError('schema_conflict', 'Current button schema version is required.')

    const action = recordButtonAction
    const hash = await canonicalHash({ action, input: command.input, expected: command.expected, controlEpoch: command.controlEpoch ?? null })
    const { patch, permit } = await authorizeButton(policy, ctx, { appId, targetEntityId: entityId, fieldIds: [button.fieldId], cost: [], inputHash: hash, commandId: command.commandId }, [row])
    if (button.confirmation && !confirmed) throw new AdmissionError('validation', 'Confirm this button before updating the record.')
    const change = await writer.prepareChange(ctx, scope, { ref, expectedVersion: row.version, changes: { [button.fieldId]: button.value } })
    return {
      commandId: command.commandId, appId, action, canonicalInputHash: hash, permit,
      guards: [...change.guards, ...patch.guards], mutations: [...change.mutations, ...patch.reservationMutations],
      audit: change.audit, events: [], outbox: [], committedResult: change.next,
      changed: [{ ref, version: change.next.version }],
      accessSubjects: [{ ref, fieldIds: [button.fieldId] }],
    }
  }
}

export function createRecordButtonProjection(policy: PolicyPort) {
  const uniformByRequest = new WeakMap<RequestContext, Map<string, Promise<boolean>>>()
  return async (ctx: RequestContext, scope: PolicyScope, descriptor: EntityDescriptor, row: RevisionRef): Promise<RecordButton[]> => {
    const { appId, entityId } = row.ref
    const uniform = uniformByRequest.get(ctx) ?? new Map<string, Promise<boolean>>()
    uniformByRequest.set(ctx, uniform)
    const advertised = (descriptor.schema.recordButtons ?? []).filter(button => scope.readableFieldIds.includes(button.fieldId))
    return Promise.all(advertised.map(async button => {
      const { id, label, confirmation, fieldId } = button
      const target = { appId, targetEntityId: entityId, fieldIds: [fieldId], cost: [], inputHash: '0'.repeat(64) }
      async function allowed(expected: RevisionRef[]) {
        try { await authorizeButton(policy, ctx, target, expected); return true }
        catch (error) {
          if (error instanceof Error && 'code' in error && ['forbidden', 'not_found', 'grant_expired', 'grant_revoked'].includes(String(error.code))) return false
          throw error
        }
      }
      let enabled = false
      if (canTarget(ctx, scope, descriptor, button)) {
        const key = [appId, entityId, scope.policyVersion, fieldId].join(':')
        const unbound = uniform.get(key) ?? allowed([])
        uniform.set(key, unbound)
        enabled = await unbound || await allowed([row])
      }
      return { id, label, confirmation, enabled }
    }))
  }
}
