import { useState } from 'react'
import { createUlid } from '../../../core/shared/ids'
import type { BaseCollaboratorsData, CustomBaseRole, TablePermission } from '../../../domains/records/manual/base-role'
import { tablePermissions } from '../../../domains/records/manual/base-role'
import { readApi } from '../../shared/api'

const permissionLabels: Record<TablePermission, string> = {
  read: 'Read', comment: 'Comment', create: 'Create', update: 'Update', delete: 'Delete', export: 'Export',
}

export function CustomBaseRoleEditor({ appId, tables, roles, selected, onSelect, onSaved }: {
  appId: string
  tables: BaseCollaboratorsData['tables']
  roles: CustomBaseRole[]
  selected: string
  onSelect(id: string): void
  onSaved(id: string): void
}) {
  const role = roles.find(role => role.id === selected)
  return <section className="cr-records-panel cr-form" aria-label="Custom base roles">
    <h3>Custom roles</h3>
    <label className="cr-field">Choose a custom role<select value={selected} onChange={event => onSelect(event.target.value)}>
      <option value="">New custom role</option>
      {roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
    </select></label>
    <RoleForm key={role ? `${role.id}:${role.version}` : 'new'} appId={appId} tables={tables} role={role} onSaved={onSaved} />
  </section>
}

function RoleForm({ appId, tables, role, onSaved }: {
  appId: string
  tables: BaseCollaboratorsData['tables']
  role?: CustomBaseRole
  onSaved(id: string): void
}) {
  const [name, setName] = useState(role?.name ?? '')
  const [grants, setGrants] = useState(() => new Map(role?.grants.map(grant => [grant.entityId, grant.permissions])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function toggle(entityId: string, permission: TablePermission, checked: boolean) {
    setGrants(current => {
      const next = new Map(current)
      const allowed = current.get(entityId) ?? []
      next.set(entityId, checked ? [...allowed, permission] : permission === 'read' ? [] : allowed.filter(value => value !== permission))
      return next
    })
  }
  async function save() {
    setBusy(true)
    setError('')
    try {
      const { data } = await readApi<{ state: 'committed'; value: CustomBaseRole }>(`/api/v1/records/bases/${appId}/custom-roles`, {
        method: 'POST',
        body: JSON.stringify({
          commandId: createUlid(), id: role?.id, name, version: role?.version ?? 0,
          grants: tables.flatMap(({ id }) => {
            const permissions = grants.get(id) ?? []
            return permissions.length ? [{ entityId: id, permissions }] : []
          }),
        }),
      })
      onSaved(data.value.id)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <form className="cr-form" aria-label="Custom role permissions" onSubmit={event => { event.preventDefault(); void save() }}>
    <label className="cr-field">Role name<input required maxLength={80} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
    <p>Enable Read to grant other permissions on a table. Saving applies the permissions to everyone assigned this role.</p>
    {tables.map(table => {
      const allowed = grants.get(table.id) ?? []
      return <fieldset className="cr-form-fields" key={table.id} disabled={busy}>
        <legend>{table.label}</legend>
        <div className="cr-actions">{tablePermissions.map(permission =>
          <label className="cr-choice" key={permission}>
            <input type="checkbox" checked={allowed.includes(permission)} disabled={permission !== 'read' && !allowed.includes('read')}
              onChange={event => toggle(table.id, permission, event.target.checked)} />
            {permissionLabels[permission]}
          </label>)}</div>
      </fieldset>
    })}
    {error && <p role="alert">{error}</p>}
    <button className="cr-button" disabled={busy || !name.trim()}>{role ? 'Save custom role' : 'Create custom role'}</button>
  </form>
}
