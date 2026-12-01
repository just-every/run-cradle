import type { Principal, RequestContext } from './ports'
import { and, trustedPredicate } from '../admission/sql.server'
import { AuthorityError } from './errors'

const manualBaseOwner = `b.owner_id=p.id OR EXISTS(SELECT 1 FROM manual_base_roles r
 WHERE r.app_id=b.id AND r.principal_id=p.id AND r.policy_id=m.policy_id AND r.role='owner')`
const automationAuthor = `EXISTS(SELECT 1 FROM operators member WHERE member.id=p.human_id AND member.active=1)
 AND (EXISTS(SELECT 1 FROM manual_record_bases b WHERE b.id=m.app_id AND (
  ${manualBaseOwner} OR EXISTS(SELECT 1 FROM manual_base_roles r
   WHERE r.app_id=b.id AND r.principal_id=p.id AND r.policy_id=m.policy_id AND r.role='creator')))
 OR (o.role='owner' AND NOT EXISTS(SELECT 1 FROM manual_record_bases b WHERE b.id=m.app_id)))`

/** Issuer policy or role decreases fence the delegated read or write in its own SQL. */
export function delegationGuard(principalId: string) {
 const grant=and(
  trustedPredicate('g.id=d.grant_id'),trustedPredicate('g.delegate_id=d.principal_id'),trustedPredicate('g.issuer_id=d.issuer_id'),
  trustedPredicate('g.app_id=d.app_id'),trustedPredicate("g.state='active'"),trustedPredicate('g.revoked_at IS NULL'),trustedPredicate('g.restore_hold=0'),
  trustedPredicate("g.starts_at<=unixepoch('subsec')*1000"),trustedPredicate("g.expires_at>unixepoch('subsec')*1000"),
  trustedPredicate("julianday(json_extract(g.spec_json,'$.period.startsAt'))<=julianday('now')"),
  trustedPredicate("julianday(json_extract(g.spec_json,'$.period.endsAt'))>julianday('now')"),
  trustedPredicate('p.authentication_epoch=g.issuer_epoch'),trustedPredicate("delegate.state='active'"),trustedPredicate('delegate.authentication_epoch=g.delegate_epoch'))
 const current=and(
  trustedPredicate('d.principal_id=?',[principalId]),trustedPredicate('d.revoked_at IS NULL'),trustedPredicate("p.state='active'"),
  trustedPredicate('p.authentication_epoch=d.issuer_epoch'),trustedPredicate("m.state='active'"),
  trustedPredicate('m.version=d.issuer_membership_version'),trustedPredicate('policy.id=d.issuer_policy_id'),
  trustedPredicate('policy.version=d.issuer_policy_version'),trustedPredicate("o.status='active'"),
  trustedPredicate(`CASE WHEN d.kind='automation' THEN (${automationAuthor}) ELSE o.role='owner' END`),
  trustedPredicate('o.version=d.base_operator_version'),
  trustedPredicate(`d.grant_id IS NULL OR EXISTS(SELECT 1 FROM authority_grants g
    JOIN authority_principals delegate ON delegate.id=g.delegate_id WHERE ${grant.sql})`,grant.values),
  trustedPredicate('d.automation_id IS NULL OR EXISTS(SELECT 1 FROM automations automation WHERE automation.id=d.automation_id AND automation.enabled=1)'))
 return trustedPredicate(`EXISTS(SELECT 1 FROM authority_delegations d
  JOIN authority_principals p ON p.id=d.issuer_id
  JOIN authority_memberships m ON m.principal_id=p.id AND m.app_id=d.app_id
  JOIN authority_policies policy ON policy.id=m.policy_id AND policy.app_id=m.app_id
  JOIN oa_operators o ON o.id=d.base_operator_id
  JOIN cradle_base_operators projection ON projection.base_id=o.id AND projection.principal_id=p.id
  WHERE ${current.sql})`,current.values)
}

export async function delegatedPrincipal(db: D1Database, principal: Principal): Promise<Principal> {
 const bound=await db.prepare(`SELECT d.principal_id,d.grant_id,g.version AS grant_version
  FROM authority_delegations d LEFT JOIN authority_grants g ON g.id=d.grant_id
  WHERE d.principal_id=?`).bind(principal.id).first<{principal_id:string;grant_id:string|null;grant_version:number|null}>()
 if (!bound) return principal
 const guard=delegationGuard(principal.id)
 if (!await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first())
  throw new AuthorityError('grant_revoked','The issuer changed or revoked this delegation.')
 return {...principal,delegationBound:true,
  ...(bound.grant_id&&bound.grant_version?{delegationGrant:{id:bound.grant_id,version:bound.grant_version}}:{})}
}

export const ownerDelegationSnapshot=(db:D1Database,ctx:RequestContext,appId:string)=>
 delegationSnapshot(db,ctx,appId,false)

export const automationAuthorSnapshot=(db:D1Database,ctx:RequestContext,appId:string)=>
 delegationSnapshot(db,ctx,appId,true)

/** A native session approves delegation. Background work does not depend on its lifetime. */
async function delegationSnapshot(db: D1Database, ctx: RequestContext, appId: string, automation: boolean) {
 const message=automation?'A current base owner or creator session is required.':'Current owner and app access are required.'
 const {id,authenticationEpoch,baseSessionId}=ctx.principal
 if(ctx.principal.kind!=='human'||!ctx.principal.sessionId||!baseSessionId)
  throw new AuthorityError('forbidden',message)
 const role=automation?automationAuthor:"o.role='owner'"
 const baseOwner=`EXISTS(SELECT 1 FROM manual_record_bases b WHERE b.id=m.app_id AND (${manualBaseOwner}))`
 const row=await db.prepare(`SELECT o.id AS base_id,o.version AS base_version,
  m.version AS membership_version,policy.id AS policy_id,policy.version AS policy_version,policy.rules_json,
  ${baseOwner} AS base_owner
  FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
  JOIN cradle_base_operators projection ON projection.base_id=o.id
  JOIN authority_principals p ON p.id=projection.principal_id
  JOIN authority_memberships m ON m.principal_id=p.id AND m.app_id=?
  JOIN authority_policies policy ON policy.id=m.policy_id AND policy.app_id=m.app_id
  WHERE s.id=? AND p.id=? AND p.state='active' AND p.authentication_epoch=?
   AND (${role}) AND o.status='active' AND s.operator_version=o.version
   AND s.revoked_at IS NULL AND s.expires_at>unixepoch('subsec')*1000 AND m.state='active'`)
  .bind(appId,baseSessionId,id,authenticationEpoch)
  .first<{base_id:string;base_version:number;membership_version:number;policy_id:string;policy_version:number;rules_json:string;base_owner:number}>()
 if(!row)throw new AuthorityError('forbidden',message)
 const current=(extra:string)=>trustedPredicate(`EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
  JOIN cradle_base_operators projection ON projection.base_id=o.id
  JOIN authority_principals p ON p.id=projection.principal_id
  JOIN authority_memberships m ON m.principal_id=p.id AND m.app_id=?
  JOIN authority_policies policy ON policy.id=m.policy_id AND policy.app_id=m.app_id
  WHERE s.id=? AND p.id=? AND o.id=? AND o.version=? AND (${role})
   AND o.status='active' AND s.operator_version=o.version AND s.revoked_at IS NULL
   AND s.expires_at>unixepoch('subsec')*1000 AND m.state='active' AND m.version=?
   AND policy.id=? AND policy.version=?${extra})`,[appId,baseSessionId,id,row.base_id,row.base_version,row.membership_version,row.policy_id,row.policy_version])
 return {row,guard:current(''),baseOwnerGuard:current(` AND ${baseOwner}`)}
}
