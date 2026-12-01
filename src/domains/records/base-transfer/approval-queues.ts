import {z} from 'zod'
import type {Field} from '../contracts'
import {approvalQueueDefinition, queueActionField, queueConditionField, queueFieldIds, queueTitleField} from '../approval-queues/definition'
import {idSchema, validateCell} from '../validators'
import {ImportInputError} from './input-error'
import {remapFieldValue} from './metadata-remap'

export const portableApprovalQueueSchema = z.object({
  id: idSchema,
  tableId: idSchema,
  version: z.number().int().positive(),
  definition: approvalQueueDefinition,
}).strict()

export type PortableApprovalQueue = z.infer<typeof portableApprovalQueueSchema>

export function validatePortableApprovalQueue(queue: PortableApprovalQueue, fields: readonly Field[]) {
  const {definition} = queue
  const field = (id: string) => {
    const found = fields.find(item => item.id === id)
    if (!found) throw new ImportInputError(`${definition.name}: approval queue references an unavailable field.`)
    return found
  }
  queueFieldIds(definition).forEach(field)
  if (!queueTitleField(field(definition.titleFieldId)))
    throw new ImportInputError(`${definition.name}: invalid approval queue title field.`)
  if (definition.viewerFieldId && field(definition.viewerFieldId).type !== 'person')
    throw new ImportInputError(`${definition.name}: invalid approval queue viewer field.`)
  if (definition.condition) {
    const condition = field(definition.condition.fieldId)
    if (!queueConditionField(condition))
      throw new ImportInputError(`${definition.name}: invalid approval queue condition field.`)
    validateCell({...condition, required: false}, definition.condition.value)
  }
  for (const action of definition.actions) {
    for (const [id, value] of Object.entries(action.changes)) {
      const target = field(id)
      if (!queueActionField(target))
        throw new ImportInputError(`${definition.name}: invalid approval queue action field.`)
      validateCell(target, value)
    }
  }
}

export function remapApprovalQueue(queue: PortableApprovalQueue, fields: readonly Field[], map: Map<string, string>): PortableApprovalQueue {
  const {definition} = queue
  const mapped = (id: string) => map.get(id)!
  const field = (id: string) => fields.find(item => item.id === id)!
  const condition = definition.condition
  return {
    ...queue,
    id: mapped(queue.id),
    tableId: mapped(queue.tableId),
    definition: {
      ...definition,
      titleFieldId: mapped(definition.titleFieldId),
      detailFieldIds: definition.detailFieldIds.map(mapped),
      ...(definition.viewerFieldId ? {viewerFieldId: mapped(definition.viewerFieldId)} : {}),
      ...(condition ? {condition: {fieldId: mapped(condition.fieldId), value: remapFieldValue(field(condition.fieldId), condition.value, map)}} : {}),
      actions: definition.actions.map(action => ({
        ...action,
        changes: Object.fromEntries(Object.entries(action.changes).map(([id, value]) =>
          [mapped(id), remapFieldValue(field(id), value, map)])),
      })),
    },
  }
}
