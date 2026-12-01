import { z } from 'zod'
import type { AdmissionPort, SqlMutation } from '../../admission/ports'
import type { PolicyPort, RequestContext } from '../../authority/ports'
import type { DescriptorRegistry } from '../descriptors.server'
import { canonical, canonicalHash } from '../../admission/canonical'
import { registerTable, trustedPredicate } from '../../admission/sql.server'
import { AdmissionError } from '../../admission/errors'
import { assertGuards } from '../fence.server'
import { liveSchemaPredicate } from '../trash/schema-markers.server'
import { idSchema } from '../validators'
import { createUlid } from '../../../core/shared/ids'
import { baseAccess } from './base-access.server'
import { baseRoles, type BaseCollaboratorsData, type BaseRole, type TableGrant } from './base-role'
import { customRoleRules, roleRules } from './role-policy'
import { policies, memberships } from './authority.server'
import {
  customAssignmentCountGuard, customRoleGuard, customRoleInput, customRoles, linkedCustomRoles,
  listCustomRoles, readCustomRole,
} from './custom-role-store.server'

const roleTable = registerTable('manual_base_roles',
  ['app_id', 'principal_id', 'role', 'custom_role_id', 'destructive', 'policy_id', 'version', 'created_at', 'updated_at'])

const assignment = {
  commandId: idSchema,
  principalId: idSchema,
  destructive: z.boolean().default(false),
  version: z.number().int().nonnegative(),
}
const roleInput = z.discriminatedUnion('role', [
  z.object({ ...assignment, role: z.enum(baseRoles) }).strict(),
  z.object({ ...assignment, role: z.literal('custom'), customRoleId: idSchema }).strict(),
])

export function createBaseCollaborators(db: D1Database, policy: PolicyPort, admission: AdmissionPort, registry: DescriptorRegistry) {
  const tables = (appId: string) => registry.list(appId)
    .filter(descriptor => descriptor.schema.physicalRevision.startsWith('manual_')).map(descriptor => descriptor.schema)

  async function access(ctx: RequestContext, appId: string) {
    const result = await baseAccess(db, ctx, appId)
    if (!result) throw new AdmissionError('not_found', 'Manual base not found.')
    const { guards, ownerId, ...safe } = result
    return safe
  }

  async function owner(ctx: RequestContext, appId: string) {
    const result = await baseAccess(db, ctx, appId)
    if (!result?.canManage) throw new AdmissionError('forbidden', 'Only a base owner can manage base collaborators.')
    return result
  }

  async function list(ctx: RequestContext, appId: string): Promise<BaseCollaboratorsData> {
    const auth = await owner(ctx, appId)
    const [rows, roles] = await Promise.all([
      db.prepare(`SELECT p.id,o.name,o.email,CASE WHEN m.policy_id=r.policy_id THEN r.role END AS role,
        CASE WHEN m.policy_id=r.policy_id THEN r.custom_role_id END AS custom_role_id,
        CASE WHEN m.policy_id=r.policy_id THEN r.destructive END AS destructive,r.version
        FROM authority_principals p JOIN operators o ON o.id=p.human_id
        LEFT JOIN authority_memberships m ON m.principal_id=p.id AND m.app_id=? AND m.state='active'
        LEFT JOIN manual_base_roles r ON r.principal_id=p.id AND r.app_id=?
        WHERE p.kind='human' AND p.state='active' AND o.active=1 ORDER BY o.name,p.id`)
        .bind(appId, appId).all<{id:string;name:string;email:string|null;role:BaseRole|null;custom_role_id:string|null;destructive:number|null;version:number|null}>(),
      listCustomRoles(db, appId),
    ])
    await assertGuards(db, auth.guards)
    return {
      items: rows.results.map(row => ({
        id: row.id, name: row.name, email: row.email,
        role: row.id === auth.ownerId ? 'owner' : row.custom_role_id ? 'custom' : row.role,
        customRoleId: row.custom_role_id,
        destructive: row.id === auth.ownerId || row.destructive === 1,
        version: row.version ?? 0,
        originalOwner: row.id === auth.ownerId,
      })),
      customRoles: roles,
      tables: tables(appId).map(({ id, label }) => ({ id, label })),
    }
  }

  async function grantAuthority(ctx: RequestContext, appId: string, hash: string, preset: BaseRole | null, grants: TableGrant[], requireCurrentTables = true) {
    const schemas = tables(appId)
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

  async function save(ctx: RequestContext, appId: string, body: unknown) {
    const input = roleInput.parse(body)
    const auth = await owner(ctx, appId)
    if (input.principalId === auth.ownerId) throw new AdmissionError('forbidden', 'The original base owner remains an owner.')
    const hash = await canonicalHash({ appId, ...input })
    const replay = await admission.replay(ctx, input.commandId, 'base.role', appId, hash)
    if (replay) return replay.result
    const activeOperator = trustedPredicate(`EXISTS(SELECT 1 FROM authority_principals p JOIN operators o ON o.id=p.human_id
      WHERE p.id=? AND p.kind='human' AND p.state='active' AND o.active=1)`, [input.principalId])
    if (!await db.prepare(`SELECT 1 WHERE ${activeOperator.sql}`).bind(...activeOperator.values).first())
      throw new AdmissionError('not_found', 'Active operator not found.')
    const custom = input.role === 'custom' ? await readCustomRole(db, appId, input.customRoleId) : null
    if (input.role === 'custom' && !custom) throw new AdmissionError('not_found', 'Custom role not found in this base.')
    const preset = input.role === 'custom' ? null : input.role
    const [previous, membership, authority] = await Promise.all([
      db.prepare('SELECT version FROM manual_base_roles WHERE app_id=? AND principal_id=?')
        .bind(appId, input.principalId).first<{version:number}>(),
      db.prepare('SELECT version FROM authority_memberships WHERE app_id=? AND principal_id=?')
        .bind(appId, input.principalId).first<{version:number}>(),
      grantAuthority(ctx, appId, hash, preset, custom?.grants ?? [], false),
    ])
    if ((previous?.version ?? 0) !== input.version)
      throw new AdmissionError('version_conflict', 'Base role changed. Refresh collaborators.')
    const policyId = createUlid()
    const now = Date.parse(ctx.now)
    const rules = preset ? roleRules(input.principalId, preset, authority.schemas)
      : customRoleRules(input.principalId, custom!.grants, authority.schemas)
    const row = {
      app_id: appId, principal_id: input.principalId, role: preset ?? 'read-only', custom_role_id: custom?.id ?? null,
      destructive: preset === 'creator' && input.destructive ? 1 : 0, policy_id: policyId,
      version: input.version + 1, updated_at: ctx.now,
    }
    const guards = [...auth.guards, ...authority.guards, activeOperator, ...(custom ? [customRoleGuard(appId, custom)] : [])]
    return (await admission.commit(ctx, {
      commandId: input.commandId, action: 'base.role', appId, canonicalInputHash: hash,
      permit: { ...authority.permit, action: 'base.role' }, guards,
      mutations: [
        { kind: 'insert', table: policies, row: { id: policyId, app_id: appId,
          name: custom?.name ?? `Base ${preset}`, rules_json: canonical(rules), version: 1, created_at: now, updated_at: now } },
        membership
          ? { kind: 'update', table: memberships, set: { policy_id: policyId, state: 'active', version: membership.version + 1 },
            where: trustedPredicate('app_id=? AND principal_id=? AND version=?', [appId, input.principalId, membership.version]), expectedRows: 1 }
          : { kind: 'insert', table: memberships, row: { app_id: appId, principal_id: input.principalId, policy_id: policyId, state: 'active', legacy: 0, version: 1 } },
        previous
          ? { kind: 'update', table: roleTable, set: row,
            where: trustedPredicate('app_id=? AND principal_id=? AND version=?', [appId, input.principalId, input.version]), expectedRows: 1 }
          : { kind: 'insert', table: roleTable, row: { ...row, created_at: ctx.now } },
      ],
      audit: [{ action: 'base.role', subject: null, changes: [], sourceIds: [], personalContentRefs: [input.principalId] }],
      events: [], outbox: [], committedResult: { role: input.role, version: row.version },
    })).result
  }

  async function saveCustomRole(ctx: RequestContext, appId: string, body: unknown) {
    const input = customRoleInput.parse(body)
    const auth = await owner(ctx, appId)
    const hash = await canonicalHash({ appId, ...input })
    const action = 'base.custom-role'
    const replay = await admission.replay(ctx, input.commandId, action, appId, hash)
    if (replay) return replay.result

    const now = Date.parse(ctx.now)
    const id = input.id ?? createUlid()
    const existing = input.id ? await readCustomRole(db, appId, id) : null
    if (input.id && !existing) throw new AdmissionError('not_found', 'Custom role not found in this base.')
    if ((existing?.version ?? 0) !== input.version)
      throw new AdmissionError('version_conflict', 'Custom role changed. Refresh collaborators.')
    const nameAvailable = trustedPredicate('NOT EXISTS(SELECT 1 FROM manual_custom_roles WHERE app_id=? AND name=? AND id<>?)',
      [appId, input.name, id])
    if (!await db.prepare(`SELECT 1 WHERE ${nameAvailable.sql}`).bind(...nameAvailable.values).first())
      throw new AdmissionError('validation', 'That custom role name is already in use in this base.')

    const { schemas, guards, permit } = await grantAuthority(ctx, appId, hash, null, input.grants)
    const assignments = existing ? (await db.prepare(`SELECT r.principal_id,r.policy_id,r.version AS role_version,p.version
      ${linkedCustomRoles}
      JOIN authority_policies p ON p.id=r.policy_id AND p.app_id=r.app_id
      WHERE r.app_id=? AND r.custom_role_id=?`).bind(appId, id)
      .all<{principal_id:string;policy_id:string;role_version:number;version:number}>()).results : []
    const row = { name: input.name, grants_json: canonical(input.grants), version: input.version + 1, updated_at: ctx.now }
    const mutations: SqlMutation[] = [existing
      ? { kind: 'update', table: customRoles, set: row,
        where: trustedPredicate('app_id=? AND id=? AND version=?', [appId, id, existing.version]), expectedRows: 1 }
      : { kind: 'insert', table: customRoles, row: { ...row, id, app_id: appId, created_at: ctx.now } }]
    for (const assignment of assignments) {
      guards.push(trustedPredicate(`EXISTS(SELECT 1 ${linkedCustomRoles}
        WHERE r.app_id=? AND r.custom_role_id=? AND r.principal_id=? AND r.policy_id=? AND r.version=?)`,
      [appId, id, assignment.principal_id, assignment.policy_id, assignment.role_version]))
      mutations.push({
        kind: 'update', table: policies,
        set: { name: input.name, version: assignment.version + 1, updated_at: now,
          rules_json: canonical(customRoleRules(assignment.principal_id, input.grants, schemas)) },
        where: trustedPredicate('id=? AND version=?', [assignment.policy_id, assignment.version]), expectedRows: 1,
      })
    }
    return (await admission.commit(ctx, {
      commandId: input.commandId, action, appId, canonicalInputHash: hash, permit: { ...permit, action },
      guards: [...auth.guards, nameAvailable, customAssignmentCountGuard(appId, assignments.length, id), ...guards], mutations,
      audit: [{ action, subject: null, changes: [], sourceIds: [], personalContentRefs: [] }],
      events: [], outbox: [], committedResult: { id, name: input.name, version: row.version, grants: input.grants },
    })).result
  }

  return { access, list, save, saveCustomRole }
}
