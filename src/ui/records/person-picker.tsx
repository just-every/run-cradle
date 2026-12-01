import type { CellValue, Page } from '../../contracts/primitives'
import type { Field } from '../../domains/records/contracts'
import { useResource } from '../shared/api'
import { ResourceState } from '../shared/presentation'
export function recordPeoplePath(appId: string, entityId: string) {
  return `/api/v1/apps/${appId}/entities/${entityId}/people?limit=200`
}
export function PersonPicker({ appId, entityId, inputId, field, value, onChange }: {
  appId: string; entityId: string; inputId: string; field: Field; value: CellValue; onChange: (value: CellValue) => void
}) {
  const people = useResource<Page<{id: string; name: string}>>(recordPeoplePath(appId, entityId))
  return <ResourceState resource={people.resource} operation="permitted people" retry={people.refresh}>{page =>
    <select id={inputId} required={field.required} value={typeof value === 'string' ? value : ''} onChange={e => onChange(e.target.value || null)}>
      <option value="">Choose a person</option>
      {page.items.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
    </select>
  }</ResourceState>
}
