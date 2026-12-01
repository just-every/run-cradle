import {useEffect, useState} from 'react'
import {createUlid} from '../../core/shared/ids'
import {RECORD_SCHEMA_ENTITY_ID, type EntitySchema, type Field} from '../../domains/records/contracts'
import {queueActionField, queueConditionField, queueTitleField, type ApprovalQueueAction, type ApprovalQueueDefinition,
  type ApprovalQueueSummary} from '../../domains/records/approval-queues/definition'
import {useCommand} from '../shared/api'
import {CommandFeedback} from '../shared/presentation'
import {FieldInput} from './record-fields'
import {primaryRecordField} from './record-label'

type Saved = {id: string; version: number}
const newAction = (label = ''): ApprovalQueueAction => ({id: createUlid(), label, comment: '', changes: {}})

export function ApprovalQueueEditor({schema, queue, onSaved, onClose}: {
  schema: EntitySchema; queue?: ApprovalQueueSummary; onSaved(id: string): void; onClose(): void
}) {
  const [definition, setDefinition] = useState<ApprovalQueueDefinition>(() => queue?.configuration ?? {
    name: '', titleFieldId: primaryRecordField({...schema, fields: schema.fields.filter(queueTitleField)})?.id ?? schema.fields.find(queueTitleField)?.id ?? '',
    detailFieldIds: schema.fields.map(field => field.id), actions: [newAction('Approve'), newAction('Reject')],
  })
  const command = useCommand<Saved>()
  const result = command.result
  useEffect(() => { if (result.state === 'committed') onSaved(result.value.id) }, [result, onSaved])
  const busy = !['idle', 'failed', 'cancelled'].includes(result.state)
  const set = (patch: Partial<ApprovalQueueDefinition>) => setDefinition(previous => ({...previous, ...patch}))
  const conditionField = schema.fields.find(field => field.id === definition.condition?.fieldId)
  const actionFields = schema.fields.filter(queueActionField)
  const saveable = definition.titleFieldId && definition.actions.every(action => Object.keys(action.changes).length)
  return <form className="cr-form cr-approval-editor" onSubmit={event => {
    event.preventDefault()
    void command.submit('/api/v1/commands/approval-queue.save', {
      appId: schema.appId, entityId: schema.id, definition, ...(queue && {id: queue.id, version: queue.version}),
    }, [{ref: {appId: schema.appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: schema.id}, version: schema.version}])
  }}>
    <h2>{queue ? 'Edit approval queue' : 'New approval queue'}</h2>
    <label className="cr-field">Queue name<input required maxLength={200} value={definition.name} onChange={event => set({name: event.target.value})} /></label>
    <FieldSelect label="Record title field" fields={schema.fields.filter(queueTitleField)} value={definition.titleFieldId}
      onChange={titleFieldId => set({titleFieldId})} placeholder="Choose a field" required />
    <fieldset className="cr-field-tile">
      <legend>Queue filters</legend>
      <FieldSelect label="Match field" fields={schema.fields.filter(queueConditionField)} value={definition.condition?.fieldId ?? ''}
        onChange={fieldId => set({condition: fieldId ? {fieldId, value: null} : undefined})} placeholder="Any value" />
      {conditionField && definition.condition && <FieldInput appId={schema.appId} entityId={schema.id} inputId="approval-condition"
        field={{...conditionField, label: 'Matches value', required: false}} value={definition.condition.value}
        onChange={value => set({condition: {fieldId: conditionField.id, value}})} />}
      <FieldSelect label="Assigned to the current viewer" fields={schema.fields.filter(field => field.type === 'person')}
        value={definition.viewerFieldId ?? ''} onChange={viewerFieldId => set({viewerFieldId: viewerFieldId || undefined})}
        placeholder="Any person" />
    </fieldset>
    <fieldset className="cr-field-tile">
      <legend>Record details</legend>
      {schema.fields.map(field => <label key={field.id} className="cr-choice"><input type="checkbox"
        checked={definition.detailFieldIds.includes(field.id)} onChange={event => set({detailFieldIds: event.target.checked
          ? [...definition.detailFieldIds, field.id] : definition.detailFieldIds.filter(id => id !== field.id)})} />{field.label}</label>)}
    </fieldset>
    <h3>Approval actions</h3>
    <p className="cr-muted">Each action updates the fields below and posts a record comment. Matching record-update automations run automatically.</p>
    {definition.actions.map((action, index) => <ActionEditor key={action.id} action={action} index={index} schema={schema}
      fields={actionFields} onChange={next => set({actions: definition.actions.map(item => item.id === action.id ? next : item)})}
      onRemove={definition.actions.length > 1 ? () => set({actions: definition.actions.filter(item => item.id !== action.id)}) : undefined} />)}
    <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" disabled={definition.actions.length >= 12}
        onClick={() => set({actions: [...definition.actions, newAction()]})}>Add custom action</button>
    </div>
    <CommandFeedback {...command} />
    <div className="cr-actions">
      <button className="cr-button" disabled={busy || !saveable}>Save approval queue</button>
      <button type="button" className="cr-button cr-button--quiet" onClick={onClose}>Close</button>
    </div>
  </form>
}

function ActionEditor({action, index, schema, fields, onChange, onRemove}: {
  action: ApprovalQueueAction; index: number; schema: EntitySchema; fields: Field[]
  onChange(next: ApprovalQueueAction): void; onRemove?: () => void
}) {
  const changes = Object.entries(action.changes)
  const available = fields.filter(field => !Object.hasOwn(action.changes, field.id))
  const [fieldId, setFieldId] = useState('')
  return <fieldset className="cr-field-tile">
    <legend>{action.label || 'Custom action'}</legend>
    <label className="cr-field">Action label<input required maxLength={80} value={action.label}
      onChange={event => onChange({...action, label: event.target.value})} /></label>
    {changes.map(([id, value]) => {
      const field = fields.find(item => item.id === id)
      const remove = () => onChange({...action, changes: Object.fromEntries(changes.filter(([key]) => key !== id))})
      return <div key={id} className="cr-approval-field-change">
        {field ? <FieldInput appId={schema.appId} entityId={schema.id} inputId={`approval-${index}-${id}`}
          field={{...field, label: `New ${field.label}`}} value={value}
          onChange={value => onChange({...action, changes: {...action.changes, [id]: value}})} />
          : <p className="cr-error">Field unavailable. Remove it to save this action.</p>}
        <button type="button" className="cr-button cr-button--quiet" onClick={remove}>Remove {field?.label ?? 'field'}</button>
      </div>
    })}
    {available.length > 0 && changes.length < 12 && <div className="cr-approval-field-change">
      <FieldSelect label="Field to update" fields={available} value={fieldId} onChange={setFieldId} placeholder="Choose a field" />
      <button type="button" className="cr-button cr-button--quiet" disabled={!fieldId} onClick={() => {
        onChange({...action, changes: {...action.changes, [fieldId]: null}})
        setFieldId('')
      }}>Add field update</button>
    </div>}
    <label className="cr-field">Comment to post<textarea required maxLength={10000} value={action.comment}
      onChange={event => onChange({...action, comment: event.target.value})} /></label>
    {onRemove && <button type="button" className="cr-button cr-button--quiet" onClick={onRemove}>Remove action</button>}
  </fieldset>
}

function FieldSelect({label, fields, value, onChange, placeholder, required}: {
  label: string; fields: Field[]; value: string; onChange(value: string): void; placeholder: string; required?: boolean
}) {
  return <label className="cr-field">{label}<select required={required} value={value} onChange={event => onChange(event.target.value)}>
    <option value="">{placeholder}</option>
    {fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
  </select></label>
}
