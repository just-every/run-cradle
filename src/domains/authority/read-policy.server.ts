import type { PrincipalRef } from '../../contracts/primitives'
import { and, identifier, or, trustedPredicate } from '../admission/sql.server'
import type { Policy } from './contracts'
import type { RequestContext } from './ports'
import { compileFilter, type PolicyEntity } from './scope.server'
import { liveRecord } from '../records/trash/authority.server'

export function rulesForPrincipal(rules: Policy['rules'], principal: PrincipalRef) {
  return rules.filter(rule => rule.principals.some(ref => ref.id === principal.id && ref.kind === principal.kind))
}

export function evaluateReadPolicy(
  ctx: RequestContext, appId: string, entity: PolicyEntity, rules: Policy['rules'],
  purpose: 'read' | 'export' | 'provider_context',
) {
  const applicable = rules.filter(rule => rule.entityId === entity.id && (rule.purposes ?? ['read']).includes(purpose))
  const allow = applicable.filter(rule => rule.effect === 'allow')
  const deny = applicable.filter(rule => rule.effect === 'deny')
  if (!allow.length) return null

  const common = (key: 'readableFields' | 'writableFields') =>
    allow[0]![key].filter(id => allow.every(rule => rule[key].includes(id)) && !deny.some(rule => rule[key].includes(id)))
  const deniedRows = or(...deny.map(rule => compileFilter(rule.rows, entity, ctx.now)))
  const selection = and(
    ...(entity.appColumn ? [trustedPredicate(`${identifier(entity.table)}.${identifier(entity.appColumn)}=?`, [appId])] : []),
    or(...allow.map(rule => compileFilter(rule.rows, entity, ctx.now))),
    trustedPredicate(`NOT (${deniedRows.sql})`, deniedRows.values),
  )
  return {
    selection, visibility: liveRecord(ctx, appId, entity.id, entity.table, entity.idColumn),
    readableFieldIds: common('readableFields'), writableFieldIds: common('writableFields'),
    unrestrictedRows: allow.some(rule => rule.rows.kind === 'all' && rule.rows.conditions.length === 0) && !deny.length,
  }
}
