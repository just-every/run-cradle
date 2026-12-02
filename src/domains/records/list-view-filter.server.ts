import { AdmissionError } from '../admission/errors'
import type { PolicyPort, PolicyScope, RequestContext } from '../authority/ports'
import type { Filter } from './contracts'
import type { EntityDescriptor } from './descriptors.server'
import type { createRecordReader } from './query.server'
import { refSchema } from './validators'

/** A shared List definition must not disclose record IDs through its filters. */
export async function listFilterScopes(ctx: RequestContext, filter: Filter, descriptor: EntityDescriptor, policy: PolicyPort, reader: ReturnType<typeof createRecordReader>) {
  const scopes = new Map<string, PolicyScope>()
  async function visit(current: Filter): Promise<void> {
    if (current.kind !== 'condition') {
      for (const item of current.conditions) await visit(item)
      return
    }
    const relation = descriptor.fields.get(current.fieldId)?.field.relation
    if (!relation || current.op === 'empty' || current.op === 'not_empty') return
    for (const value of Array.isArray(current.value) ? current.value : [current.value]) {
      if (value === null || value === undefined) continue
      const parsed = refSchema.safeParse(value)
      if (!parsed.success || parsed.data.appId !== relation.ownerAppId || parsed.data.entityId !== relation.entityId) {
        throw new AdmissionError('validation', 'A List filter references a record outside its linked table')
      }
      const ref = parsed.data, key = `${ref.appId}:${ref.entityId}`
      let scope = scopes.get(key)
      if (!scope) {
        scope = await policy.scope(ctx, { appId: ref.appId, entityId: ref.entityId, purpose: 'read' })
        scopes.set(key, scope)
      }
      if (!scope.unrestrictedRows && !await reader.raw(ctx, scope, ref)) throw new AdmissionError('forbidden', 'A List filter references an unavailable record')
    }
  }
  await visit(filter)
  return [...scopes.values()]
}
