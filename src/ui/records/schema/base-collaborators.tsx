import { useState } from 'react'
import { createUlid } from '../../../core/shared/ids'
import type { BaseCollaborator, BaseCollaboratorsData, CustomBaseRole } from '../../../domains/records/manual/base-role'
import { baseRoles } from '../../../domains/records/manual/base-role'
import { readApi, useResource } from '../../shared/api'
import { ResourceState } from '../../shared/presentation'
import { CustomBaseRoleEditor } from './custom-base-role-editor'

export function BaseCollaborators({ appId }: { appId: string }) {
  const url = `/api/v1/records/bases/${appId}/collaborators`
  const members = useResource<BaseCollaboratorsData>(url)
  const [selectedRole, setSelectedRole] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(member: BaseCollaborator, selected: string, destructive: boolean) {
    setBusy(true)
    setError('')
    const role = selected.startsWith('custom:') ? { role: 'custom', customRoleId: selected.slice('custom:'.length) } : { role: selected }
    try {
      await readApi(url, {
        method: 'POST',
        body: JSON.stringify({ commandId: createUlid(), principalId: member.id, ...role, destructive, version: member.version }),
      })
      members.refresh()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <section className="cr-card cr-form">
    <h2>Base collaborators</h2>
    <p>Assign an existing operator a role in this base. Preset roles apply to every table. Custom roles grant access table by table.</p>
    <p>Owners manage roles and adopt schema changes. Creators adopt additive changes and author forms. Editors manage collaborative views and records. Commenters and read-only members save personal views.</p>
    {error && <p role="alert">{error}</p>}
    <ResourceState resource={members.resource} operation="base collaborators" retry={members.refresh}>{data => <div className="cr-stack">
      <CustomBaseRoleEditor appId={appId} tables={data.tables} roles={data.customRoles} selected={selectedRole} onSelect={setSelectedRole} onSaved={id => {
        setSelectedRole(id)
        members.refresh()
      }} />
      {data.items.map(member => <Collaborator key={`${member.id}:${member.version}`} member={member} roles={data.customRoles} busy={busy} onSave={save} />)}
    </div>}</ResourceState>
  </section>
}

function Collaborator({ member, roles, busy, onSave }: {
  member: BaseCollaborator
  roles: CustomBaseRole[]
  busy: boolean
  onSave(member: BaseCollaborator, role: string, destructive: boolean): Promise<void>
}) {
  const [role, setRole] = useState(member.role === 'custom' ? `custom:${member.customRoleId}` : member.role ?? 'read-only')
  const [destructive, setDestructive] = useState(member.destructive)
  return <form className="cr-records-panel cr-form" aria-label={`Role for ${member.name}`} onSubmit={event => {
    event.preventDefault()
    void onSave(member, role, destructive)
  }}>
    <h3>{member.name}</h3>
    <p>{member.email}</p>
    {member.originalOwner ? <p>Original base owner</p> : <>
      <label className="cr-field">Base role<select aria-label="Base role" value={role} onChange={event => setRole(event.target.value)}>
        <optgroup label="Preset roles">{baseRoles.map(value => <option key={value} value={value}>{value}</option>)}</optgroup>
        {roles.length > 0 && <optgroup label="Custom roles">
          {roles.map(role => <option key={role.id} value={`custom:${role.id}`}>{role.name}</option>)}
        </optgroup>}
      </select></label>
      {role === 'creator' && <label className="cr-choice"><input type="checkbox" checked={destructive} onChange={event => setDestructive(event.target.checked)} />May adopt destructive changes after impact review</label>}
      <button className="cr-button" disabled={busy}>{member.role ? 'Save base role' : 'Add to this base'}</button>
    </>}
  </form>
}
