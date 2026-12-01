import { and } from '../../admission/sql.server'
import type { PolicyPort, PolicyScope, RequestContext } from '../../authority/ports'

/** Every table contributing to an exportable view uses both policies. */
export function sharedViewScopes(policy: PolicyPort, ctx: RequestContext, allowCsv: boolean) {
  const cache = new Map<string, Promise<PolicyScope>>()

  async function load(appId: string, entityId: string): Promise<PolicyScope> {
    const read = await policy.scope(ctx, { appId, entityId, purpose: 'read' })
    if (!allowCsv) return read
    const exp = await policy.scope(ctx, { appId, entityId, purpose: 'export' })
    return {
      ...read,
      unrestrictedRows: !!read.unrestrictedRows && !!exp.unrestrictedRows,
      readableFieldIds: read.readableFieldIds.filter(id => exp.readableFieldIds.includes(id)),
      discoverableRelations: read.discoverableRelations.filter(id => exp.discoverableRelations.includes(id)),
      rowPredicate: and(read.rowPredicate, exp.rowPredicate),
      cursorPredicate: and(read.cursorPredicate ?? read.rowPredicate, exp.cursorPredicate ?? exp.rowPredicate),
      currentAuthorityGuards: [...new Set([...read.currentAuthorityGuards, ...exp.currentAuthorityGuards])],
    }
  }

  return (appId: string, entityId: string) => {
    const key = appId + ':' + entityId
    let pending = cache.get(key)
    if (!pending) {
      pending = load(appId, entityId)
      cache.set(key, pending)
    }
    return pending
  }
}
