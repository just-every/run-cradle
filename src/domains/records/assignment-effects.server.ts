import type { CellValue, Ref } from '../../contracts/primitives'
import type { RequestContext } from '../authority/ports'
import type { EntityDescriptor } from './descriptors.server'
import type { Field } from './contracts'
import type { ChannelEffects } from '../channels/ports'

export type RecordAssignmentDelivery = (ctx: RequestContext, change: {
  ref: Ref
  version: number
  row: Record<string, unknown>
  recipients: ReadonlyMap<string, readonly Field[]>
  title?: { fieldId: string; value: string }
}) => Promise<ChannelEffects>

function people(value: CellValue | undefined): string[] {
  return Array.isArray(value) ? value.filter(person => typeof person === 'string') : typeof value === 'string' ? [value] : []
}

export function prepareAssignmentEffects(deliver: RecordAssignmentDelivery, ctx: RequestContext, descriptor: EntityDescriptor,
  ref: Ref, version: number, row: Record<string, unknown>, changes: Record<string, CellValue>, before: Record<string, CellValue>) {
  const recipients = new Map<string, Field[]>()
  const actor = ctx.principal.humanId ?? ctx.principal.id
  for (const [id, value] of Object.entries(changes)) {
    const field = descriptor.fields.get(id)?.field
    if (field?.type !== 'person' || !field.notifyOnAssignment) continue
    const prior = new Set(people(before[id]))
    for (const person of new Set(people(value))) {
      if (person === actor || prior.has(person)) continue
      const fields = recipients.get(person) ?? []
      fields.push(field)
      recipients.set(person, fields)
    }
  }
  if (!recipients.size) return undefined
  const schema = descriptor.schema
  const primary = schema.primaryFieldId ? descriptor.fields.get(schema.primaryFieldId)?.field : schema.fields.find(field => field.type === 'text')
  const titleValue = primary && (changes[primary.id] !== undefined ? changes[primary.id] : before[primary.id])
  const titleText = primary?.type === 'select' ? primary.options?.find(option => option.id === titleValue)?.label
    : typeof titleValue === 'string' && primary?.type !== 'person' && primary?.type !== 'relation' ? titleValue
    : typeof titleValue === 'boolean' ? titleValue ? 'Yes' : 'No' : undefined
  const title = primary && titleText?.trim() ? { fieldId: primary.id, value: titleText } : undefined
  return deliver(ctx, { ref, version, row, recipients, title })
}
