import {z} from 'zod'
import type {Field} from '../contracts'
import {approvalQueueDefinition} from '../approval-queues/definition'
import {idSchema} from '../validators'
import {remapFieldValue} from './metadata-remap'

export const portableApprovalQueueSchema = z.object({
  id: idSchema,
  tableId: idSchema,
  version: z.number().int().positive(),
  definition: approvalQueueDefinition,
}).strict()

export type PortableApprovalQueue = z.infer<typeof portableApprovalQueueSchema>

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
