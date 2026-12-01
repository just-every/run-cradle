export const baseRoles = ['owner','creator','editor','commenter','read-only'] as const
export type BaseRole = typeof baseRoles[number]
export const tablePermissions = ['read', 'comment', 'create', 'update', 'delete', 'export'] as const
export type TablePermission = typeof tablePermissions[number]
export type TableGrant = { entityId: string; permissions: TablePermission[] }
export type CustomBaseRole = { id: string; name: string; version: number; grants: TableGrant[] }
export type BaseAccess = {role:BaseRole|'custom'|null;canManage:boolean;canAdopt:boolean;canDestruct:boolean}
export type BaseCollaborator = {
  id: string
  name: string
  email: string | null
  role: BaseAccess['role']
  customRoleId: string | null
  destructive: boolean
  version: number
  originalOwner: boolean
}
export type BaseCollaboratorsData = {
  items: BaseCollaborator[]
  customRoles: CustomBaseRole[]
  tables: { id: string; label: string }[]
}
