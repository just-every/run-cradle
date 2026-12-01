import type { PolicyPort, RequestContext } from '../../authority/ports'
import { trustedPredicate } from '../../admission/sql.server'
import { AdmissionError } from '../../admission/errors'
import type { EntitySchema } from '../contracts'
import { liveSchemaPredicate } from '../trash/schema-markers.server'
import type { BaseRole, TableGrant } from './base-role'
import { permissionActions } from './role-policy'

export async function grantAuthority(policy: PolicyPort, ctx: RequestContext, appId: string, hash: string, schemas: EntitySchema[], preset: BaseRole | null, grants: TableGrant[], requireCurrentTables = true) {
  const byTable = new Map(grants.map(grant => [grant.entityId, grant.permissions]))
  if (requireCurrentTables && grants.some(grant => !schemas.some(schema => schema.id === grant.entityId)))
    throw new AdmissionError('validation', 'Choose only current tables in this base.')
  const guards = [
    trustedPredicate(`(SELECT COUNT(*) FROM record_schemas WHERE app_id=? AND ${liveSchemaPredicate})=?`, [appId, schemas.length]),
    ...schemas.map(schema => trustedPredicate(`EXISTS(SELECT 1 FROM record_schemas WHERE app_id=? AND id=? AND version=? AND ${liveSchemaPredicate})`,
      [appId, schema.id, schema.version])),
  ]
  for (const schema of schemas) {
    const allowed = byTable.get(schema.id)
    if (!preset && !allowed) continue
    const writable = preset ? ['owner', 'creator', 'editor'].includes(preset)
      : allowed?.includes('create') || allowed?.includes('update')
    const scope = await policy.scope(ctx, { appId, entityId: schema.id, purpose: 'read' })
    if (!scope.unrestrictedRows || schema.fields.some(field => !scope.readableFieldIds.includes(field.id) ||
      writable && (preset || !field.readOnly) && field.type !== 'computed' && !scope.writableFieldIds.includes(field.id)))
      throw new AdmissionError('forbidden', 'Assigning this role requires current full table and field authority.')
    guards.push(...scope.currentAuthorityGuards)
    for (const action of allowed?.flatMap(permission => permissionActions[permission]) ?? []) {
      const grant = await policy.authorize(ctx, { appId, targetEntityId: schema.id, action, expected: [], cost: [], inputHash: hash })
      guards.push(...grant.guards)
    }
    if (allowed?.includes('export')) {
      const exported = await policy.scope(ctx, { appId, entityId: schema.id, purpose: 'export' })
      if (!exported.unrestrictedRows || schema.fields.some(field => !exported.readableFieldIds.includes(field.id)))
        throw new AdmissionError('forbidden', 'Granting export requires current full export authority.')
      guards.push(...exported.currentAuthorityGuards)
    }
  }
  const permit = await policy.authorize(ctx, { appId, action: 'release.adopt', expected: [], cost: [], inputHash: hash })
  return { schemas, guards, permit }
}
