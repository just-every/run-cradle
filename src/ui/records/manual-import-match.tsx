import { useLayoutEffect, useRef } from 'react'
import type { Field } from '../../domains/records/contracts'
import { csvMatchTypes } from '../../domains/records/csv-mapping-contracts'

// A blank select is an unfinished choice. Only the distinct "create" option
// produces an empty list, so losing a mapped column never changes the mode.
export function ManualImportMatch({ fields, mappedIds, match, onChange, local, recovery }: {
  fields: Field[]; mappedIds: string[]; match: string[]; onChange: (ids: string[]) => void
  local: boolean; recovery: boolean
}) {
  const eligible = fields.filter(field => mappedIds.includes(field.id) && csvMatchTypes.includes(field.type))
  const selected = match.length ? match : ['create']
  const group = useRef<HTMLFieldSetElement>(null)
  const focusIndex = useRef<number | null>(null)
  function changeFields(ids: string[], index: number) {
    focusIndex.current = Math.min(index, ids.length - 1)
    onChange(ids)
  }
  useLayoutEffect(() => {
    if (focusIndex.current === null) return
    group.current?.querySelectorAll('select')[focusIndex.current]?.focus()
    focusIndex.current = null
  }, [match.length])
  return <fieldset ref={group} className="cr-form-fields cr-import-match">
    <legend>Identify rows</legend>
    {local && <p>If stores share item numbers, match Store and Item together. Use a text field to keep codes like 007 distinct from 7.</p>}
    {!mappedIds.length && <p>Map at least one column above to continue.</p>}
    {selected.map((id, index) => <div className="cr-actions" key={index}>
      <label className="cr-field">{index === 0 ? 'Match existing records by' : `Matching field ${index + 1}`}
        <select required value={id} onChange={event => {
          const value = event.target.value
          onChange(value === 'create' ? [] : selected.map((field, i) => i === index ? value : field))
        }}>
          <option value="">Choose a mapped field</option>
          {recovery && selected.length === 1 && <option value="_record_id">Original record ID (recovery only)</option>}
          {eligible.filter(field => field.id === id || !match.includes(field.id)).map(field =>
            <option key={field.id} value={field.id}>{field.label}</option>)}
          {local && selected.length === 1 && <option value="create">Create every row (no matching)</option>}
        </select>
      </label>
      {selected.length > 1 && <button type="button" className="cr-button cr-button--quiet"
        onClick={() => changeFields(match.filter((_, i) => i !== index), index)}>Remove matching field {index + 1}</button>}
    </div>)}
    {local && match.length > 0 && match[0] !== '_record_id' &&
      <button type="button" className="cr-button cr-button--quiet" disabled={match.includes('') || match.length >= eligible.length}
        onClick={() => changeFields([...match, ''], match.length)}>Add matching field</button>}
    {!match.length && <p className="cr-notice">Each valid row creates a record. Importing this file again can create duplicates.</p>}
    {match.length > 1 && <p>{match.includes('')
      ? 'Choose the missing matching field or remove it to continue.'
      : 'Fill in every matching field. A repeated combination in the file or multiple matches in the table will be rejected.'}</p>}
  </fieldset>
}
