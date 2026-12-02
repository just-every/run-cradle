import type { CellValue, Id } from '../../contracts/primitives'
import type { Field } from './contracts'

export const recordButtonAction = 'record.button-run'

export type RecordButtonDefinition = {
  id: Id
  label: string
  fieldId: Id
  value: CellValue
  confirmation: boolean
}

export type RecordButton = Pick<RecordButtonDefinition, 'id' | 'label' | 'confirmation'> & { enabled: boolean }

export function isRecordButtonTarget(field: Field) {
  return !field.readOnly && !['computed', 'relation', 'person', 'attachment'].includes(field.type)
}
