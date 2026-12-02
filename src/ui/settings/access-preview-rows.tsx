import type { AuthorityFilter } from '../../domains/authority/contracts'
import type { AccessPreviewField, AccessPreviewRules } from '../../domains/authority/access-preview'

export type RowEditor = {
  mode: 'keep' | 'all' | 'none' | 'condition'
  fieldId: string
  op: 'eq' | 'ne' | 'contains'
  value: string
}

export function draftRows(editor: RowEditor, field?: AccessPreviewField): AuthorityFilter | undefined {
  if (editor.mode === 'keep') return undefined
  if (editor.mode === 'all') return { kind: 'all', conditions: [] }
  if (editor.mode === 'none') return { kind: 'any', conditions: [] }
  return { kind: 'condition', fieldId: editor.fieldId, op: editor.op, value: field?.filterType === 'boolean' ? editor.value === 'yes' : editor.value }
}

export function AccessPreviewRows({ fields, rule, value, onChange }: {
  fields: AccessPreviewField[]
  rule?: AccessPreviewRules['rules'][number]
  value: RowEditor
  onChange: (value: RowEditor) => void
}) {
  const filterFields = fields.filter(field => field.filterType)
  const filterField = filterFields.find(field => field.id === value.fieldId)
  return <>
    <label className="cr-field">Rows in this rule
      <select aria-label="Rows in this rule" value={value.mode} onChange={event => onChange({ ...value, mode: event.target.value as RowEditor['mode'] })}>
        {rule && <option value="keep">Keep current row filter</option>}
        <option value="all">All records</option>
        <option value="none">No records</option>
        {filterFields.length > 0 && <option value="condition">Records matching a condition</option>}
      </select>
    </label>
    {value.mode === 'condition' && <>
      <label className="cr-field">Filter field
        <select aria-label="Filter field" required value={value.fieldId} onChange={event => onChange({ ...value, fieldId: event.target.value, op: 'eq', value: '' })}>
          <option value="">Choose a field</option>
          {filterFields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
        </select>
      </label>
      {filterField && <>
        <label className="cr-field">Filter operator
          <select aria-label="Filter operator" value={value.op} onChange={event => onChange({ ...value, op: event.target.value as RowEditor['op'] })}>
            <option value="eq">Is</option>
            <option value="ne">Is not</option>
            {filterField.filterType === 'text' && <option value="contains">Contains</option>}
          </select>
        </label>
        <label className="cr-field">Filter value
          {filterField.filterType === 'select' || filterField.filterType === 'boolean'
            ? <select aria-label="Filter value" required value={value.value} onChange={event => onChange({ ...value, value: event.target.value })}>
              <option value="">Choose a value</option>
              {(filterField.options ?? [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }]).map(option =>
                <option key={option.id} value={option.id}>{option.label}</option>,
              )}
            </select>
            : <input aria-label="Filter value" required value={value.value}
              type={filterField.filterType === 'date' ? 'date' : 'text'}
              inputMode={filterField.filterType === 'number' ? 'decimal' : undefined} maxLength={1000}
              onChange={event => onChange({ ...value, value: event.target.value })} />}
        </label>
      </>}
    </>}
  </>
}
