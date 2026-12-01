import type { CellValue } from '../../contracts/primitives'
import type { EntitySchema } from '../../domains/records/contracts'
import { FieldInput } from './record-fields'

export type LinkedRecordDraft = { fieldId: string; schema: EntitySchema; values: Record<string, CellValue> }
export type LinkedRecordCreation = {
  recordId: string
  draft?: LinkedRecordDraft
  start?: (draft: LinkedRecordDraft) => void
  update: (draft: LinkedRecordDraft | null) => void
}

export function RelationshipCreateFields({ draft, update }: { draft: LinkedRecordDraft; update: LinkedRecordCreation['update'] }) {
  return <fieldset className="cr-form cr-form-fields">
    <legend>New linked record in {draft.schema.label}</legend>
    <p className="cr-muted">Save record creates and links this record.</p>
    {draft.schema.fields.map(field => <FieldInput key={field.id} inputId={`new-link-${draft.fieldId}-${field.id}`}
      appId={draft.schema.appId} entityId={draft.schema.id} field={field}
      value={draft.values[field.id] ?? null} onChange={value => update({ ...draft, values: { ...draft.values, [field.id]: value } })} />)}
    <button type="button" className="cr-button cr-button--quiet" onClick={() => update(null)}>Cancel new linked record</button>
  </fieldset>
}
