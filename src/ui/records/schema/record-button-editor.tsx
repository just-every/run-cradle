import { useId } from 'react'
import { createUlid } from '../../../core/shared/ids'
import type { SchemaDraft } from '../../../domains/records/manual/contracts'
import { isRecordButtonTarget, type RecordButtonDefinition } from '../../../domains/records/record-button'
import { FieldInput } from '../record-fields'

type Table = SchemaDraft['tables'][number]

export function RecordButtonEditor({ appId, table, onChange }: {
  appId: string
  table: Table
  onChange(buttons: RecordButtonDefinition[]): void
}) {
  const targets = table.fields.filter(isRecordButtonTarget)
  const buttons = table.recordButtons ?? []
  const heading = useId()
  function update(next: RecordButtonDefinition) {
    onChange(buttons.map(button => button.id === next.id ? next : button))
  }
  function add() {
    const field = targets[0]
    if (field) onChange([...buttons, { id: createUlid(), label: '', fieldId: field.id, value: field.type === 'boolean' ? true : null, confirmation: true }])
  }
  return <section className="cr-stack" aria-labelledby={heading}>
    <h3 id={heading}>Button columns</h3>
    {buttons.map((button, index) => {
      const field = targets.find(target => target.id === button.fieldId)
      return <fieldset className="cr-card cr-stack" key={button.id}>
        <legend>{button.label || `Button column ${index + 1}`}</legend>
        <label className="cr-field">Button label<input required maxLength={160} value={button.label} onChange={event => update({ ...button, label: event.target.value })} /></label>
        <div className="cr-field"><label htmlFor={`button-field-${button.id}`}>Field to update</label><select id={`button-field-${button.id}`} required value={field?.id ?? ''} onChange={event => {
          const next = targets.find(target => target.id === event.target.value)
          if (next) update({ ...button, fieldId: next.id, value: next.type === 'boolean' ? true : null })
        }}>
          <option value="" disabled>Choose a field</option>
          {targets.map(target => <option key={target.id} value={target.id}>{target.label}</option>)}
        </select></div>
        {field && <FieldInput key={field.id} appId={appId} entityId={table.id} inputId={`button-value-${button.id}`} field={{ ...field, label: 'Value to set', help: undefined }} value={button.value} onChange={value => update({ ...button, value })} />}
        <label className="cr-choice"><input type="checkbox" checked={button.confirmation} onChange={event => update({ ...button, confirmation: event.target.checked })} /> Require confirmation</label>
        <div><button type="button" className="cr-button cr-button--quiet" onClick={() => onChange(buttons.filter(item => item.id !== button.id))}>Remove button column</button></div>
      </fieldset>
    })}
    <div><button type="button" className="cr-button cr-button--add" disabled={!targets.length} onClick={add}>Add button column</button></div>
  </section>
}
