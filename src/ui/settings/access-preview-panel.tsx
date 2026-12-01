import { useState } from 'react'
import { accessPreviewPath, type AccessPreviewOptions, type AccessPreviewRules } from '../../domains/authority/access-preview'
import { useResource } from '../shared/api'
import { ResourceState } from '../shared/presentation'
import { AccessPreviewDraftForm } from './access-preview-draft'

export function AccessPreviewPanel({ appId }: { appId: string }) {
  const options = useResource<AccessPreviewOptions>(`${accessPreviewPath}?appId=${encodeURIComponent(appId)}`)
  const [open, setOpen] = useState(false)
  if (['loading', 'forbidden', 'not_found', 'signed_out'].includes(options.resource.state)) return null
  return <details className="cr-detail" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Preview access as a member</summary>
    {open && <ResourceState resource={options.resource} operation="access preview options" retry={options.refresh}>
      {data => <PreviewSelection appId={appId} options={data} />}
    </ResourceState>}
  </details>
}

function PreviewSelection({ appId, options }: { appId: string; options: AccessPreviewOptions }) {
  const [target, setTarget] = useState('')
  const [entityId, setEntityId] = useState('')
  const query = new URLSearchParams({ appId, entityId, target })
  const details = useResource<AccessPreviewRules>(target && entityId ? `${accessPreviewPath}/rules?${query}` : null)
  if (!options.tables.length) return <p>No tables with full read access are available for preview.</p>

  return <div className="cr-stack">
    <label className="cr-field">Preview as
      <select aria-label="Preview as" value={target} onChange={event => setTarget(event.target.value)}>
        <option value="">Choose a person or role</option>
        <optgroup label="People">{options.people.map(person =>
          <option key={person.id} value={person.id}>{person.name}{person.email ? ` (${person.email})` : ''}</option>,
        )}</optgroup>
        {options.roles.length > 0 && <optgroup label="Base role defaults">{options.roles.map(role =>
          <option key={role} value={role}>{role}</option>,
        )}</optgroup>}
      </select>
    </label>
    <label className="cr-field">Table
      <select aria-label="Table" value={entityId} onChange={event => setEntityId(event.target.value)}>
        <option value="">Choose a table</option>
        {options.tables.map(table => <option key={table.id} value={table.id}>{table.label}</option>)}
      </select>
    </label>
    {target && entityId && <ResourceState resource={details.resource} operation="current read rules" retry={details.refresh}>
      {data => <AccessPreviewDraftForm key={data.revision} appId={appId} entityId={entityId} target={target} details={data} reload={details.refresh} />}
    </ResourceState>}
  </div>
}
