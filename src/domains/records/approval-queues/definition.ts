import {z} from 'zod'
import type {Field} from '../contracts'
import {cellValueSchema, idSchema} from '../validators'

export const approvalQueueAction = z.object({
  id: idSchema,
  label: z.string().trim().min(1).max(80),
  changes: z.record(idSchema, cellValueSchema).refine(changes => {
    const count = Object.keys(changes).length
    return count > 0 && count <= 12
  }, 'Choose between one and twelve fields to update.'),
  comment: z.string().trim().min(1).max(10000),
}).strict()

export const approvalQueueDefinition = z.object({
  name: z.string().trim().min(1).max(200),
  titleFieldId: idSchema,
  detailFieldIds: z.array(idSchema).max(500),
  condition: z.object({fieldId: idSchema, value: cellValueSchema}).strict().optional(),
  viewerFieldId: idSchema.optional(),
  actions: z.array(approvalQueueAction).min(1).max(12),
}).strict()

export type ApprovalQueueDefinition = z.infer<typeof approvalQueueDefinition>
export type ApprovalQueueAction = z.infer<typeof approvalQueueAction>
export type ApprovalQueueConfiguration = {
  id: string
  version: number
  createdAt: string
  updatedAt: string
  definition: ApprovalQueueDefinition
}
export type ApprovalQueueSummary = {
  id: string
  version: number
  name: string
  configuration?: ApprovalQueueDefinition
}

export function queueConditionField(field: Field) {
  return !['computed', 'relation', 'attachment', 'multi_select'].includes(field.type)
}
export function queueTitleField(field: Field) {
  return queueConditionField(field) && field.type !== 'person'
}
export function queueActionField(field: Field) {
  return !field.readOnly && (queueConditionField(field) || field.type === 'multi_select')
}
export function queueFieldIds(definition: ApprovalQueueDefinition) {
  return [...new Set([definition.titleFieldId, ...definition.detailFieldIds])]
}
