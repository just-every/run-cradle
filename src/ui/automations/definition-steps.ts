import { createUlid } from '../../core/shared/ids'
import type { RecordAutomationAction, RecordAutomationDefinition } from '../../domains/automations/contracts'
import type { EntitySchema, Filter } from '../../domains/records/contracts'

type ControlStep = NonNullable<RecordAutomationDefinition['steps']>[number]
export type ActionDraft = { id: string; action: RecordAutomationAction }
export type PathDraft = { id: string; when: Filter; actions: ActionDraft[] }
export type StepDraft = { id: string } & (
  | { kind: 'action'; action: ActionDraft }
  | { kind: 'condition'; when: Filter; actions: ActionDraft[] }
  | { kind: 'branch'; paths: PathDraft[]; otherwise?: ActionDraft[] }
  | { kind: 'repeat'; find: Filter; actions: ActionDraft[] }
)

export function actionDraft(action: RecordAutomationAction = { kind: 'notify', operatorId: '', title: 'A record changed' }): ActionDraft {
  return { id: createUlid(), action }
}

export function initialFilter(entity: EntitySchema): Filter {
  const field = entity.fields.find(field => field.id === entity.primaryFieldId) ?? entity.fields[0]
  return {
    kind: 'all',
    conditions: [{ kind: 'condition', fieldId: field.id, op: 'eq', value: null }],
  }
}

export function pathDraft(when: Filter, actions = [actionDraft()]): PathDraft {
  return { id: createUlid(), when, actions }
}

export function newStep(kind: StepDraft['kind'], entity: EntitySchema): StepDraft {
  const id = createUlid()
  switch (kind) {
    case 'action': return { id, kind, action: actionDraft() }
    case 'condition': return { id, kind, when: initialFilter(entity), actions: [actionDraft()] }
    case 'branch': return { id, kind, paths: [pathDraft(initialFilter(entity))] }
    case 'repeat': return { id, kind, find: initialFilter(entity), actions: [actionDraft()] }
  }
}

export function definitionSteps(definition: RecordAutomationDefinition): StepDraft[] {
  const steps = definition.steps ?? definition.actions.map(action => ({ kind: 'action' as const, action }))
  return steps.map(step => {
    const id = createUlid()
    switch (step.kind) {
      case 'action': return { id, kind: step.kind, action: actionDraft(step.action) }
      case 'condition': return { id, kind: step.kind, when: step.when, actions: step.actions.map(actionDraft) }
      case 'branch': return {
        id, kind: step.kind, paths: step.paths.map(path => pathDraft(path.when, path.actions.map(actionDraft))),
        otherwise: step.otherwise?.map(actionDraft),
      }
      case 'repeat': return { id, kind: step.kind, find: step.find, actions: step.actions.map(actionDraft) }
    }
  })
}

export function saveDefinition(definition: RecordAutomationDefinition, drafts: StepDraft[]): RecordAutomationDefinition {
  const steps: ControlStep[] = drafts.map(step => {
    switch (step.kind) {
      case 'action': return { kind: step.kind, action: step.action.action }
      case 'condition': return { kind: step.kind, when: step.when, actions: step.actions.map(row => row.action) }
      case 'branch': return {
        kind: step.kind, paths: step.paths.map(path => ({ when: path.when, actions: path.actions.map(row => row.action) })),
        otherwise: step.otherwise?.map(row => row.action),
      }
      case 'repeat': return { kind: step.kind, find: step.find, actions: step.actions.map(row => row.action) }
    }
  })
  if (!definition.steps && steps.every(step => step.kind === 'action')) {
    return { ...definition, actions: steps.map(step => step.action) }
  }
  return { ...definition, actions: [], steps }
}

export function editRow<Row extends { id: string }>(rows: Row[], id: string, edit: (row: Row) => Row): Row[] {
  return rows.map(row => row.id === id ? edit(row) : row)
}

export function moveRow<Row>(rows: Row[], index: number, direction: -1 | 1): Row[] {
  const next = rows.slice()
  const [row] = next.splice(index, 1)
  next.splice(index + direction, 0, row)
  return next
}
