import type { EntitySchema, Filter } from '../../domains/records/contracts'
import { FilterEditor } from '../records/filter-editor'
import { AutomationActionEditor } from './action-editor'
import { actionDraft, editRow, initialFilter, type ActionDraft } from './definition-steps'

export type AutomationEditorContext = {
  appId: string
  entity: EntitySchema
  recipients: { id: string; displayName: string }[]
}

export function AutomationFilter({ entity, label, filter, onChange }: {
  entity: EntitySchema
  label: string
  filter: Filter
  onChange: (filter: Filter) => void
}) {
  const group: Filter = filter.kind === 'condition' ? { kind: 'all', conditions: [filter] } : filter
  return <fieldset className="cr-form-fields cr-stack">
    <legend>{label}</legend>
    <FilterEditor schema={entity} filter={group} onChange={onChange} />
    {group.kind === 'all' && group.conditions.length === 0 && <p className="cr-muted">Matches every record in {entity.label}.</p>}
  </fieldset>
}

export function ControlActionFields({ context, row, onChange }: {
  context: AutomationEditorContext
  row: ActionDraft
  onChange: (edit: (row: ActionDraft) => ActionDraft) => void
}) {
  const { action } = row
  function setCondition(when: Filter | undefined) {
    onChange(current => ({ ...current, action: { ...current.action, when } }))
  }
  return <>
    <AutomationActionEditor {...context} action={action}
      onChange={next => onChange(current => ({ ...current, action: { ...next, when: current.action.when } }))} />
    {action.when && <AutomationFilter entity={context.entity} label="Action conditions" filter={action.when} onChange={setCondition} />}
    <button type="button" className="cr-button cr-button--quiet" disabled={!action.when && !context.entity.fields.length}
      onClick={() => setCondition(action.when ? undefined : initialFilter(context.entity))}>
      {action.when ? 'Remove action condition' : 'Add action condition'}
    </button>
  </>
}

export function ControlActionList({ context, rows, onChange }: {
  context: AutomationEditorContext
  rows: ActionDraft[]
  onChange: (edit: (rows: ActionDraft[]) => ActionDraft[]) => void
}) {
  return <div className="cr-stack">
    {rows.map((row, index) => <fieldset key={row.id} className="cr-form-fields cr-stack">
      <legend>Action {index + 1}</legend>
      <ControlActionFields context={context} row={row} onChange={edit => onChange(current => editRow(current, row.id, edit))} />
      {rows.length > 1 && <button type="button" className="cr-button cr-button--quiet"
        onClick={() => onChange(current => current.filter(action => action.id !== row.id))}>Remove action {index + 1}</button>}
    </fieldset>)}
    <button type="button" className="cr-button cr-button--quiet" disabled={rows.length >= 10}
      onClick={() => { const row = actionDraft(); onChange(current => [...current, row]) }}>Add action</button>
  </div>
}
