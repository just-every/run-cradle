import { and, trustedPredicate } from '../admission/sql.server'
import { assertGuards } from '../records/fence.server'
import { manualOwnerGuards } from '../records/manual/authority.server'
import { baseAccess } from '../records/manual/base-access.server'
import { baseRoles } from '../records/manual/base-role'
import { roleRules } from '../records/manual/role-policy'
import type { EntitySchema } from '../records/contracts'
import type { Policy } from './contracts'
import { AuthorityError, denied } from './errors'
import type { RequestContext } from './ports'
import { rulesForPrincipal } from './read-policy.server'
import { policyRuleSchema } from './validators'

export async function previewOwner(db: D1Database, ctx: RequestContext, appId: string) {
  if (ctx.principal.kind !== 'human' || !ctx.principal.sessionId || ctx.principal.credentialId)
    return denied('A current base owner session is required.')
  const access = await baseAccess(db, ctx, appId)
  if (access) {
    if (!access.canManage) return denied('Only a base owner can preview access.')
    return { guards: access.guards, roles: baseRoles }
  }

  // Source-owned bases have no manual role assignments. Their owner is the
  // installation owner with active membership in this application.
  const guards = [...manualOwnerGuards(ctx), trustedPredicate(
    `NOT EXISTS(SELECT 1 FROM manual_record_bases WHERE id=?)
      AND EXISTS(SELECT 1 FROM authority_memberships WHERE app_id=? AND principal_id=? AND state='active')`,
    [appId, appId, ctx.principal.id],
  )]
  const current = and(...guards)
  if (!await db.prepare(`SELECT 1 WHERE ${current.sql}`).bind(...current.values).first())
    return denied('Only a base owner can preview access.')
  return { guards, roles: [] as readonly never[] }
}

const activePerson = `FROM authority_memberships m
  JOIN authority_policies p ON p.id=m.policy_id AND p.app_id=m.app_id
  JOIN authority_principals a ON a.id=m.principal_id
  JOIN operators o ON o.id=a.human_id
  WHERE m.app_id=? AND m.state='active' AND a.kind='human' AND a.state='active' AND o.active=1
    AND NOT EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=a.id AND g.app_id<>m.app_id)`

export async function previewPeople(db: D1Database, appId: string, owner: Awaited<ReturnType<typeof previewOwner>>) {
  const guard = and(...owner.guards)
  const people = await db.prepare(`SELECT a.id,o.name,o.email ${activePerson} AND (${guard.sql}) ORDER BY o.name,a.id`)
    .bind(appId, ...guard.values).all<{ id: string; name: string; email: string | null }>()
  await assertGuards(db, owner.guards)
  return people.results
}

export async function previewTarget(
  db: D1Database, ctx: RequestContext, schema: EntitySchema, target: string, owner: Awaited<ReturnType<typeof previewOwner>>,
) {
  const role = owner.roles.find(value => value === target)
  const schemaRevision = `${schema.id}:${schema.version}:${schema.physicalRevision}`
  if (role) {
    const rules = roleRules(ctx.principal.id, role, [schema])
      .filter(rule => rule.entityId === schema.id)
      .map(rule => ({ ...rule, id: schema.id }))
    return { principalId: ctx.principal.id, rules, guards: owner.guards, revision: `${role}:${schemaRevision}` }
  }

  const row = await db.prepare(`SELECT p.id,p.version,p.rules_json,m.version AS membership_version ${activePerson} AND a.id=?`)
    .bind(schema.appId, target).first<{ id: string; version: number; rules_json: string; membership_version: number }>()
  if (!row) throw new AuthorityError('not_found', 'Active base member not found.', 404)
  const rules = rulesForPrincipal(policyRuleSchema.array().parse(JSON.parse(row.rules_json)), { id: target, kind: 'human' })
  const guards = [
    ...owner.guards,
    trustedPredicate(
      `EXISTS(SELECT 1 ${activePerson} AND a.id=? AND m.version=? AND p.id=? AND p.version=?)`,
      [schema.appId, target, row.membership_version, row.id, row.version],
    ),
  ]
  return { principalId: target, rules, guards, revision: `${target}:${row.id}:${row.version}:${row.membership_version}:${schemaRevision}` }
}
