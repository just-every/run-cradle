import { useState, type FormEvent } from 'react'
import type { EntitySchema } from '../../domains/records/contracts'
import type { RecordAutomationDefinition } from '../../domains/automations/contracts'
import { automationTriggerLabel } from '../../domains/automations/trigger-label'
import { createUlid } from '../../core/shared/ids'
import { readApi,useResource } from '../shared/api'
import { ResourceState } from '../shared/presentation'
import { AutomationTestPanel } from './test-panel'
import { AutomationControlSummary } from './control-summary'
import { AutomationControlEditor } from './control-editor'
import { definitionSteps, saveDefinition } from './definition-steps'

export type SavedAutomation={id:string;version:number;definitionVersion:number;definition:RecordAutomationDefinition;expiresAt:string|null}
type EditorProps = { appId: string; entity: EntitySchema; existing?: SavedAutomation; onSaved: () => void; onCancel: () => void }

function hasControls(definition: RecordAutomationDefinition) {
  return Boolean(definition.steps || definition.actions.some(action => action.when))
}

export function AutomationDefinitionEditor(props: EditorProps) {
  const saved = props.existing?.definition
  if (saved?.trigger && saved.trigger.kind !== 'form_submitted' && !hasControls(saved)) {
    return <AutomationControlSummary definition={saved} onClose={props.onCancel} />
  }
  return <EditableDefinition {...props} />
}

function EditableDefinition({ appId, entity, existing, onSaved, onCancel }: EditorProps) {
  const [definition, setDefinition] = useState<RecordAutomationDefinition>(existing?.definition ?? {
    name: '', appId, entityId: entity.id, event: 'created', enabled: true,
    actions: [{ kind: 'notify', operatorId: '', title: 'A record was created' }],
  })
  const [steps, setSteps] = useState(() => definitionSteps(definition))
  const [days, setDays] = useState(7)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const scope = `appId=${encodeURIComponent(appId)}&entityId=${encodeURIComponent(entity.id)}`
  const recipients = useResource<{ recipients: { id: string; displayName: string }[] }>(`/api/user-automations/recipients?${scope}`)
  const formTrigger = definition.trigger?.kind === 'form_submitted' ? definition.trigger : null
  const savedForms = useResource<{ forms: { id: string; title: string }[] }>(formTrigger ? `/api/user-automations/forms?${scope}` : null)
  const selectedFormId = savedForms.resource.data?.forms.find(form => form.id === formTrigger?.formId)?.id ?? ''
  const canSave = !busy && recipients.resource.state === 'ready' && (!formTrigger || Boolean(selectedFormId))

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canSave) return
    setBusy(true)
    setError(null)
    try {
      await readApi('/api/user-automations', {
        method: 'POST',
        body: JSON.stringify({
          commandId: createUlid(),
          ...(existing ? { id: existing.id, version: existing.version } : {}),
          expiresAt: new Date(Date.now() + days * 86400000).toISOString(),
          definition: saveDefinition(definition, steps),
        }),
      })
      onSaved()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save the automation.')
    } finally {
      setBusy(false)
    }
  }

  return <form className="cr-card cr-stack" onSubmit={save} aria-label="Automation definition">
    <h3>{existing ? 'Edit automation' : 'New automation'} · {entity.label}</h3>
    <label className="cr-field">Automation name
      <input required maxLength={100} value={definition.name} onChange={event => setDefinition({ ...definition, name: event.target.value })} />
    </label>
    {definition.trigger && !formTrigger ? <p>When · {automationTriggerLabel(definition)}</p> : <label className="cr-field">When
      <select value={formTrigger ? 'form_submitted' : definition.event} onChange={event => {
        const value = event.target.value
        setDefinition({ ...definition, event: value === 'updated' ? 'updated' : 'created',
          trigger: value === 'form_submitted' ? { kind: 'form_submitted', formId: '' } : undefined })
      }}>
        <option value="created">A record is created</option>
        <option value="updated">A record is updated</option>
        <option value="form_submitted">A form is submitted</option>
      </select>
    </label>}
    {formTrigger && <ResourceState resource={savedForms.resource} operation="saved forms" retry={savedForms.refresh}>
      {({ forms }) => forms.length ? <>
        <label className="cr-field">Saved form
          <select required value={selectedFormId} onChange={event => setDefinition({
            ...definition, trigger: { kind: 'form_submitted', formId: event.target.value },
          })}>
            <option value="">Choose a form</option>
            {forms.map(form => <option key={form.id} value={form.id}>{form.title}</option>)}
          </select>
        </label>
        {formTrigger.formId && !selectedFormId && <p className="cr-muted">The previously selected form is unavailable. Choose another form to save.</p>}
      </> : <p className="cr-muted">Create a record form for this table before saving a form submission automation.</p>}
    </ResourceState>}
    <ResourceState resource={recipients.resource} operation="automation recipients" retry={recipients.refresh}>
      {data => <AutomationControlEditor context={{ appId, entity, recipients: data.recipients }} steps={steps} onChange={setSteps} />}
    </ResourceState>
    <label className="cr-field">Approve for
      <select value={days} onChange={event => setDays(Number(event.target.value))}>
        {[7, 14, 30].map(day => <option key={day} value={day}>{day} days</option>)}
      </select>
    </label>
    <label><input type="checkbox" checked={definition.enabled} onChange={event => setDefinition({ ...definition, enabled: event.target.checked })} /> Enable after saving</label>
    {existing && !definition.trigger && existing.definition.trigger?.kind !== 'form_submitted' && !hasControls(existing.definition) && <AutomationTestPanel id={existing.id} entity={entity} event={existing.definition.event} />}
    <p className="cr-muted">Runs use your current record policy. After approval expires, save again to renew it. Updates cannot repeat the same automation in a chain.</p>
    {error && <p className="cr-error" role="alert">{error}</p>}
    <div className="cr-toolbar">
      <button className="cr-button" disabled={!canSave}>{busy ? 'Saving…' : 'Save automation'}</button>
      <button className="cr-button cr-button--quiet" type="button" onClick={onCancel} disabled={busy}>Cancel</button>
    </div>
  </form>
}
