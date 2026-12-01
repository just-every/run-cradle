import type {Field} from '../contracts'
import {validateCell} from '../validators'
import {queueActionField, queueConditionField, queueFieldIds, queueTitleField, type ApprovalQueueDefinition} from './definition'

export function validateQueueFields(definition: ApprovalQueueDefinition, fields: readonly Field[]) {
  const field = (id: string) => {
    const found = fields.find(item => item.id === id)
    if (!found) throw new Error(`${definition.name}: approval queue references an unavailable field.`)
    return found
  }
  queueFieldIds(definition).forEach(field)
  if (!queueTitleField(field(definition.titleFieldId)))
    throw new Error(`${definition.name}: invalid approval queue title field.`)
  if (definition.viewerFieldId && field(definition.viewerFieldId).type !== 'person')
    throw new Error(`${definition.name}: invalid approval queue viewer field.`)
  if (definition.condition) {
    const condition = field(definition.condition.fieldId)
    if (!queueConditionField(condition))
      throw new Error(`${definition.name}: invalid approval queue condition field.`)
    validateCell({...condition, required: false}, definition.condition.value)
  }
  for (const action of definition.actions) {
    for (const [id, value] of Object.entries(action.changes)) {
      const target = field(id)
      if (!queueActionField(target))
        throw new Error(`${definition.name}: invalid approval queue action field.`)
      validateCell(target, value)
    }
  }
}
