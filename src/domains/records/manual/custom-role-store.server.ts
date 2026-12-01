import { z } from 'zod'
import { registerTable, trustedPredicate } from '../../admission/sql.server'
import { idSchema } from '../validators'
import { tablePermissions, type CustomBaseRole } from './base-role'

export const customRoles = registerTable('manual_custom_roles',
  ['id', 'app_id', 'name', 'grants_json', 'version', 'created_at', 'updated_at'])

const grant = z.object({
  entityId: idSchema,
  permissions: z.array(z.enum(tablePermissions)).min(1).max(tablePermissions.length)
    .refine(permissions => new Set(permissions).size === permissions.length && permissions.includes('read'),
      'Each table grant requires Read and unique permissions.'),
}).strict()

export const customRoleInput = z.object({
  commandId: idSchema,
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(80),
  version: z.number().int().nonnegative(),
  grants: z.array(grant).refine(grants => new Set(grants.map(item => item.entityId)).size === grants.length,
    'A table may appear only once.'),
}).strict()

type StoredRole = Pick<CustomBaseRole, 'id' | 'name' | 'version'> & { grants_json: string }
const decode = ({ id, name, version, grants_json }: StoredRole): CustomBaseRole =>
  ({ id, name, version, grants: JSON.parse(grants_json) })

export async function listCustomRoles(db: D1Database, appId: string) {
  const rows = await db.prepare('SELECT id, name, version, grants_json FROM manual_custom_roles WHERE app_id=? ORDER BY name, id')
    .bind(appId).all<StoredRole>()
  return rows.results.map(decode)
}

export async function readCustomRole(db: D1Database, appId: string, id: string) {
  const row = await db.prepare('SELECT id, name, version, grants_json FROM manual_custom_roles WHERE app_id=? AND id=?')
    .bind(appId, id).first<StoredRole>()
  return row && decode(row)
}

export const customRoleGuard = (appId: string, role: Pick<CustomBaseRole, 'id' | 'version'>) =>
  trustedPredicate('EXISTS(SELECT 1 FROM manual_custom_roles WHERE app_id=? AND id=? AND version=?)',
    [appId, role.id, role.version])

// Only assignments whose policy still backs the membership can affect current access.
export const linkedCustomRoles = `FROM manual_base_roles r
  JOIN authority_memberships m ON m.app_id=r.app_id AND m.principal_id=r.principal_id AND m.policy_id=r.policy_id
`
const customAssignments = `${linkedCustomRoles} WHERE r.app_id=? AND r.custom_role_id IS NOT NULL`

export const customAssignmentCountGuard = (appId: string, count: number, roleId?: string) =>
  roleId
    ? trustedPredicate(`(SELECT count(*) ${customAssignments} AND r.custom_role_id=?)=?`, [appId, roleId, count])
    : trustedPredicate(`(SELECT count(*) ${customAssignments})=?`, [appId, count])
