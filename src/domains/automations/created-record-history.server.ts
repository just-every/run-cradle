import {and,identifier} from '../admission/sql.server'
import type {PolicyPort,RequestContext} from '../authority/ports'
import type {DescriptorRegistry} from '../records/descriptors.server'
import {refSchema} from '../records/validators'

export async function visibleCreatedRecord(db:D1Database,policy:PolicyPort,descriptors:DescriptorRegistry,ctx:RequestContext,appId:string,value:unknown) {
 if(!value)return undefined
 const parsed=refSchema.safeParse(value)
 if(!parsed.success||parsed.data.appId!==appId)return undefined
 const ref=parsed.data,table=descriptors.list(appId).find(candidate=>candidate.schema.id===ref.entityId)
 if(!table)return undefined
 try{
  const scope=await policy.scope(ctx,{appId,entityId:ref.entityId,purpose:'read'})
  const guard=and(scope.rowPredicate,...scope.currentAuthorityGuards)
  const row=await db.prepare(`SELECT 1 FROM ${identifier(table.table.tableId)} WHERE ${identifier(table.idColumn)}=? AND ${identifier(table.lifecycleColumn)}<>'deleted' AND (${guard.sql})`)
   .bind(ref.recordId,...guard.values).first()
  return row?ref:undefined
 }catch(error){
  if(error instanceof Error&&'code'in error&&['forbidden','not_found','grant_revoked','grant_expired'].includes(String(error.code)))return undefined
  throw error
 }
}
