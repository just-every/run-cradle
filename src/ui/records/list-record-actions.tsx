import { useEffect, useId, useState, type ReactNode } from 'react'
import type { CellValue, Ref } from '../../contracts/primitives'
import type { EntitySchema, Field, RecordRow } from '../../domains/records/contracts'
import type { ViewColorRule } from '../../domains/records/view-presentation'
import { useCommand } from '../shared/api'
import { CommandFeedback } from '../shared/presentation'
import { CellDisplay, FieldInput } from './record-fields'
import { RelationshipPicker } from './relationship-picker'

export function listRecordsChanged() {
  window.dispatchEvent(new Event('records-changed'))
}

export function useListPatch(key: string, onSaved: () => void) {
  const command = useCommand<RecordRow>(key)
  useEffect(() => {
    if (command.result.state === 'committed') {
      command.reset()
      onSaved()
      listRecordsChanged()
    }
  }, [command.result.state])
  return {
    ...command,
    busy: !['idle', 'failed'].includes(command.result.state),
    patch: (row: RecordRow, fieldId: string, value: CellValue) => command.submit(
      '/api/v1/commands/record.patch', { ref: row.ref, changes: { [fieldId]: value } }, [{ ref: row.ref, version: row.version }],
    ),
    move: (row: RecordRow, viewId: string, source: string[], destination: string[]) => command.submit(
      '/api/v1/commands/record.patch', { ref: row.ref, listMove: { viewId, source, destination } }, [{ ref: row.ref, version: row.version }],
    ),
  }
}

export function MoveListRecord({ row, field, onClose }: { row: RecordRow; field: Field; onClose: () => void }) {
  const command = useListPatch(`list-move:${row.id}:${field.id}`, onClose)
  const [value, setValue] = useState<CellValue>(null)
  const [version] = useState(row.version)
  const id = useId()
  return <form className="cr-form" onSubmit={event => { event.preventDefault(); if (value) void command.patch({ ...row, version }, field.id, value) }}>
    <RelationshipPicker appId={row.ref.appId} entityId={row.ref.entityId} inputId={id} field={{ ...field, required: true }} value={value} onChange={setValue} />
    <CommandFeedback {...command} />
    <div className="cr-actions">
      <button className="cr-button" disabled={!value || command.busy}>Move record</button>
      <button type="button" className="cr-button cr-button--quiet" onClick={onClose}>Cancel move</button>
    </div>
  </form>
}

export function ListCell({ row, schema, field, editable, children, color }: {
  row: RecordRow; schema: EntitySchema; field: Field; editable: boolean; children?: ReactNode; color?: ViewColorRule['color']
}) {
  const cell = row.fields[field.id]
  const [draft, setDraft] = useState<{ value: CellValue; version: number } | null>(null)
  const command = useListPatch(`list-cell:${row.id}:${field.id}`, () => setDraft(null))
  const id = useId()
  if (draft && editable) return <form className="cr-form" onSubmit={event => {
    event.preventDefault()
    void command.patch({ ...row, version: draft.version }, field.id, draft.value)
  }}>
    <FieldInput appId={schema.appId} entityId={schema.id} subject={row.ref} inputId={id} field={field} value={draft.value} onChange={value => setDraft({ ...draft, value })} />
    <CommandFeedback {...command} />
    <div className="cr-actions">
      <button className="cr-button" disabled={command.busy}>Save cell</button>
      <button className="cr-button cr-button--quiet" type="button" onClick={() => { command.reset(); setDraft(null) }}>Cancel edit</button>
    </div>
  </form>
  return <div className="cr-list-cell" data-view-color={color}>
    <span>{children ?? <CellDisplay appId={schema.appId} field={field} cell={cell} record={{ ...row.ref, fieldId: field.id }} />}</span>
    {editable && cell?.state === 'value' && <button type="button" className="cr-button cr-button--quiet" onClick={() => setDraft({ value: cell.value, version: row.version })}>Edit {field.label}</button>}
  </div>
}

export type ListDrag = { row: RecordRow; parentFieldId: string; parent?: Ref; source?: string[] }
