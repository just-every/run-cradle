import type { Ref, RevisionRef } from '../../../contracts/primitives'
import { ApiError } from '../../../core/registry/errors'
import { canonical, canonicalHash } from '../../admission/canonical'
import type { AuditFact } from '../../admission/ports'
import type { RequestContext } from '../../authority/ports'
import type { RecordActionDependencies } from '../actions.server'

/** Replay must cover the same relation fields and cascades the operator already reviewed. */
export async function trashEffects(root: Ref, audit: readonly AuditFact[]) {
  const rootKey = canonical(root)
  const effects = audit.flatMap(fact => !fact.subject || canonical(fact.subject) === rootKey ? [] : [
    canonical({
      ref: fact.subject,
      action: fact.action === 'record.restore' ? 'record.delete' : fact.action,
      fields: fact.changes.map(change => change.fieldId).sort(),
    }),
  ]).sort()
  return effects.length ? canonicalHash(effects) : null
}

export function describeTrashConflict({ policy, reader, descriptors }: Pick<RecordActionDependencies, 'policy' | 'reader' | 'descriptors'>) {
  return async (ctx: RequestContext, command: { expected: RevisionRef[] }, error: Error) => {
    const issues: { path: string; fieldId: string; message: string }[] = [], currentVersions: RevisionRef[] = []
    for (const [index, expected] of command.expected.entries()) {
      const { ref } = expected
      try {
        const scope = await policy.scope(ctx, { appId: ref.appId, entityId: ref.entityId, purpose: 'read' })
        const current = await reader.record(ctx, scope, ref)
        if (current.version === expected.version) continue
        const changed = await reader.otherActorCellChanges(ctx, [expected])
        await reader.assertScope(ctx, scope)
        const fields = descriptors.get(ref.appId, ref.entityId).schema.fields
        for (const field of fields) {
          const cell = current.fields[field.id]
          if (cell?.state === 'value' && changed.has(`${ref.recordId}:${field.id}`))
            issues.push({ path: `expected.${index}`, fieldId: field.id, message: `${field.label}: record changed; current value is ${JSON.stringify(cell.value)}.` })
        }
        currentVersions.push({ ref, version: current.version })
      } catch (failure) {
        if (!(failure instanceof Error && 'code' in failure && ['forbidden', 'not_found'].includes(String(failure.code)))) throw failure
      }
    }
    return issues.length ? new ApiError('version_conflict', 'The record change was refused. Review the current values.', { issues, currentVersions }) : error
  }
}
