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

const permissionActions = {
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
