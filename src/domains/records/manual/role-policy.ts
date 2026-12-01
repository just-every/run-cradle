import type { EntitySchema } from '../contracts'
import type { BaseRole, TableGrant, TablePermission } from './base-role'
import type { Policy } from '../../authority/contracts'
import { createUlid } from '../../../core/shared/ids'
import { ownerRules } from './authority.server'
export function roleRules(principalId:string,role:BaseRole,schemas:EntitySchema[]){
 const records=['record.create','record.patch','record.delete','record.bulk-preview','record.bulk-commit','record.undo','import.preview','import.commit','form.submit']
 const views=['view.save','view.delete','view.restore','view.preview']
 const comments=['comment.add','comment.edit','comment.delete','comment.redact']
 const actions=new Set([...views,'comment.redact',...(role!=='read-only'?comments:[]),...(['owner','creator','editor'].includes(role)?records:[]),...(['owner','creator'].includes(role)?['release.adopt','form.save']:[])])
 return ownerRules(principalId,schemas).map(rule=>({...rule,actions:rule.actions.filter(action=>actions.has(action)),writableFields:['owner','creator','editor'].includes(role)?rule.writableFields:[]}))
}

export const permissionActions = {
  read: [],
  comment: ['comment.add', 'comment.edit', 'comment.delete'],
  create: ['record.create'],
  update: ['record.patch'],
  delete: ['record.delete'],
  export: [],
} satisfies Record<TablePermission, string[]>

export function customRoleRules(principalId: string, grants: TableGrant[], schemas: EntitySchema[]): Policy['rules'] {
  const permissions = new Map(grants.map(grant => [grant.entityId, grant.permissions]))
  return schemas.flatMap(schema => {
    const allowed = permissions.get(schema.id)
    if (!allowed?.includes('read')) return []
    const writable = allowed.includes('create') || allowed.includes('update')
    const purposes: Policy['rules'][number]['purposes'] = allowed.includes('export') ? ['read', 'export'] : ['read']
    return [{
      id: createUlid(),
      entityId: schema.id,
      principals: [{ id: principalId, kind: 'human' }],
      rows: { kind: 'all', conditions: [] },
      effect: 'allow',
      purposes,
      readableFields: schema.fields.map(field => field.id),
      writableFields: writable ? schema.fields.filter(field => !field.readOnly && field.type !== 'computed').map(field => field.id) : [],
      actions: [
        ...allowed.flatMap(permission => permissionActions[permission]),
        ...(writable && schema.fields.some(field => field.type === 'attachment' && !field.readOnly) ? ['upload.begin', 'upload.complete'] : []),
      ],
    }]
  })
}

/** Apply changes to the role defaults while retaining narrower assignments. */
export function reviseCustomRoleRules(principalId: string, current: Policy['rules'], before: TableGrant[], after: TableGrant[], schemas: EntitySchema[]): Policy['rules'] {
  const previous = customRoleRules(principalId, before, schemas)
  const next = customRoleRules(principalId, after, schemas)
  const allowed = current.flatMap<Policy['rules'][number]>(rule => {
    if (rule.effect === 'deny') return [rule]
    const old = previous.find(candidate => candidate.entityId === rule.entityId)
    const updated = next.find(candidate => candidate.entityId === rule.entityId)
    if (!old || !updated) return []
    // A choice absent from both the materialized policy and the old defaults is a new grant.
    const extend = <T>(actual: T[], prior: T[], desired: T[]) => desired.filter(value => !prior.includes(value) || actual.includes(value))
    return [{
      ...rule,
      purposes: extend(rule.purposes ?? ['read'], old.purposes!, updated.purposes!),
      actions: extend(rule.actions, old.actions, updated.actions),
      readableFields: rule.readableFields.filter(id => updated.readableFields.includes(id)),
      writableFields: extend(rule.writableFields, old.writableFields, updated.writableFields)
        .filter(id => rule.writableFields.includes(id) || rule.readableFields.includes(id)),
    }]
  })
  return [...allowed, ...next.filter(rule => !previous.some(old => old.entityId === rule.entityId))]
}

export function updateCustomRoleSchema(
  principalId: string,
  grants: TableGrant[],
  current: Policy['rules'],
  prior: EntitySchema[],
  next: EntitySchema[],
): Policy['rules'] {
  const rules = current.map(rule => {
    const old = prior.find(schema => schema.id === rule.entityId)
    const schema = next.find(schema => schema.id === rule.entityId)
    if (!old || !schema) return rule
    const allowed = grants.find(grant => grant.entityId === rule.entityId)?.permissions
    const added = schema.fields.filter(field => !old.fields.some(previous => previous.id === field.id))
    const writable = schema.fields.filter(field => !field.readOnly && field.type !== 'computed')
    const owned = rule.effect === 'allow' && rule.principals.length === 1 && rule.principals[0]!.id === principalId
    const fullRead = owned && allowed?.includes('read') && old.fields.every(field => rule.readableFields.includes(field.id))
    const fullWrite = fullRead && ['record.create', 'record.patch'].some(action => rule.actions.includes(action)) &&
      old.fields.filter(field => !field.readOnly && field.type !== 'computed').every(field => rule.writableFields.includes(field.id))
    const hadUploadField = old.fields.some(field => field.type === 'attachment' && !field.readOnly)
    const hasUploadField = writable.some(field => field.type === 'attachment')
    return {
      ...rule,
      readableFields: [...rule.readableFields.filter(id => schema.fields.some(field => field.id === id)),
        ...(fullRead ? added.map(field => field.id) : [])],
      writableFields: rule.effect === 'deny' ? rule.writableFields : writable.filter(field =>
        rule.writableFields.includes(field.id) || fullWrite && added.includes(field)).map(field => field.id),
      actions: fullWrite && !hadUploadField && hasUploadField ? [...new Set([...rule.actions, 'upload.begin', 'upload.complete'])] : rule.actions,
    }
  })
  const newTables = next.filter(schema => !prior.some(old => old.id === schema.id) && !current.some(rule => rule.entityId === schema.id))
  return [...rules, ...customRoleRules(principalId, grants, newTables)]
}
