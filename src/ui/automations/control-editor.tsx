import { AutomationFilter, ControlActionFields, ControlActionList, type AutomationEditorContext } from './control-action-list'
import { actionDraft, editRow, initialFilter, moveRow, newStep, pathDraft, type StepDraft } from './definition-steps'

const stepLabels = {
  action: 'Action',
  condition: 'Conditional step',
  branch: 'Branch',
  repeat: 'Repeat',
}
type EditStep = (edit: (step: StepDraft) => StepDraft) => void
type Branch = Extract<StepDraft, { kind: 'branch' }>

export function AutomationControlEditor({ context, steps, onChange }: {
  context: AutomationEditorContext
  steps: StepDraft[]
  onChange: (edit: (steps: StepDraft[]) => StepDraft[]) => void
}) {
  const actionsOnly = steps.every(step => step.kind === 'action')
  function add(kind: StepDraft['kind']) {
    const step = newStep(kind, context.entity)
    onChange(current => [...current, step])
  }
  return <div className="cr-stack">
    {steps.map((step, index) => <fieldset key={step.id} className="cr-card cr-stack cr-automation-step">
      <legend>{actionsOnly ? `Action ${index + 1}` : `Step ${index + 1} · ${stepLabels[step.kind]}`}</legend>
      <StepFields context={context} step={step} onChange={edit => onChange(current => editRow(current, step.id, edit))} />
      {steps.length > 1 && <div className="cr-actions">
        <MoveButtons first={index === 0} last={index === steps.length - 1}
          onMove={direction => onChange(current => moveRow(current, index, direction))} />
        <button type="button" className="cr-button cr-button--quiet"
          onClick={() => onChange(current => current.filter(item => item.id !== step.id))}>
          Remove {actionsOnly ? 'action' : 'step'} {index + 1}
        </button>
      </div>}
    </fieldset>)}
    <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" disabled={steps.length >= 10} onClick={() => add('action')}>Add action</button>
      {(['condition', 'branch', 'repeat'] as const).map(kind =>
        <button key={kind} type="button" className="cr-button cr-button--quiet" disabled={steps.length >= 10 || !context.entity.fields.length}
          onClick={() => add(kind)}>Add {stepLabels[kind].toLowerCase()}</button>)}
    </div>
  </div>
}

function StepFields({ context, step, onChange }: { context: AutomationEditorContext; step: StepDraft; onChange: EditStep }) {
  switch (step.kind) {
    case 'action':
      return <ControlActionFields context={context} row={step.action}
        onChange={edit => onChange(current => current.kind === 'action' ? { ...current, action: edit(current.action) } : current)} />
    case 'condition':
      return <>
        <AutomationFilter entity={context.entity} label="Run actions when" filter={step.when}
          onChange={when => onChange(current => current.kind === 'condition' ? { ...current, when } : current)} />
        <ControlActionList context={context} rows={step.actions}
          onChange={edit => onChange(current => current.kind === 'condition' ? { ...current, actions: edit(current.actions) } : current)} />
      </>
    case 'repeat':
      return <>
        <AutomationFilter entity={context.entity} label="Find records where" filter={step.find}
          onChange={find => onChange(current => current.kind === 'repeat' ? { ...current, find } : current)} />
        <p className="cr-muted">Run these actions once for each matching record in {context.entity.label}. Repeats can process up to 1,000 records per run.</p>
        <ControlActionList context={context} rows={step.actions}
          onChange={edit => onChange(current => current.kind === 'repeat' ? { ...current, actions: edit(current.actions) } : current)} />
      </>
    case 'branch':
      return <BranchFields context={context} step={step}
        onChange={edit => onChange(current => current.kind === 'branch' ? edit(current) : current)} />
  }
}

function BranchFields({ context, step, onChange }: { context: AutomationEditorContext; step: Branch; onChange: (edit: (step: Branch) => Branch) => void }) {
  return <>
    <p className="cr-muted">Run the first matching path in the order shown.</p>
    {step.paths.map((path, index) => <fieldset key={path.id} className="cr-card cr-stack cr-automation-step">
      <legend>Path {index + 1}</legend>
      <AutomationFilter entity={context.entity} label="Match this path when" filter={path.when}
        onChange={when => onChange(current => ({ ...current, paths: editRow(current.paths, path.id, row => ({ ...row, when })) }))} />
      <ControlActionList context={context} rows={path.actions}
        onChange={edit => onChange(current => ({ ...current, paths: editRow(current.paths, path.id, row => ({ ...row, actions: edit(row.actions) })) }))} />
      {step.paths.length > 1 && <div className="cr-actions">
        <MoveButtons first={index === 0} last={index === step.paths.length - 1}
          onMove={direction => onChange(current => ({ ...current, paths: moveRow(current.paths, index, direction) }))} />
        <button type="button" className="cr-button cr-button--quiet"
          onClick={() => onChange(current => ({ ...current, paths: current.paths.filter(row => row.id !== path.id) }))}>Remove path {index + 1}</button>
      </div>}
    </fieldset>)}
    {step.otherwise && <fieldset className="cr-card cr-stack cr-automation-step">
      <legend>Otherwise</legend>
      <ControlActionList context={context} rows={step.otherwise}
        onChange={edit => onChange(current => current.otherwise ? { ...current, otherwise: edit(current.otherwise) } : current)} />
      <button type="button" className="cr-button cr-button--quiet"
        onClick={() => onChange(current => ({ ...current, otherwise: undefined }))}>Remove otherwise</button>
    </fieldset>}
    <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" disabled={step.paths.length >= 10 || !context.entity.fields.length} onClick={() => {
        const path = pathDraft(initialFilter(context.entity))
        onChange(current => ({ ...current, paths: [...current.paths, path] }))
      }}>Add path</button>
      {!step.otherwise && <button type="button" className="cr-button cr-button--quiet" onClick={() => {
        const otherwise = [actionDraft()]
        onChange(current => ({ ...current, otherwise }))
      }}>Add otherwise</button>}
    </div>
  </>
}

function MoveButtons({ first, last, onMove }: {
  first: boolean; last: boolean; onMove: (direction: -1 | 1) => void
}) {
  return <>
    <button type="button" className="cr-button cr-button--quiet" disabled={first} onClick={() => onMove(-1)}>Move up</button>
    <button type="button" className="cr-button cr-button--quiet" disabled={last} onClick={() => onMove(1)}>Move down</button>
  </>
}
