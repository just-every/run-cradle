import type {Ref} from '../../contracts/primitives'
import {and,identifier} from '../admission/sql.server'
import type {PolicyPort,RequestContext} from '../authority/ports'
import type {DescriptorRegistry} from '../records/descriptors.server'
import {refSchema} from '../records/validators'

export async function visibleCreatedRecords(db:D1Database,policy:PolicyPort,descriptors:DescriptorRegistry,ctx:RequestContext,appId:string,values:readonly unknown[]) {
 const visible:(Ref|undefined)[]=Array.from({length:values.length})
 const byTable=new Map<string,{index:number;ref:Ref}[]>()
 for(const [index,value] of values.entries()){
  if(!value)continue
  const parsed=refSchema.safeParse(value)
  if(!parsed.success||parsed.data.appId!==appId)continue
  const ref=parsed.data,group=byTable.get(ref.entityId)??[]
  group.push({index,ref})
  byTable.set(ref.entityId,group)
 }
 for(const [entityId,entries] of byTable){
  const table=descriptors.list(appId).find(candidate=>candidate.schema.id===entityId)
  if(!table)continue
  try{
   const scope=await policy.scope(ctx,{appId,entityId,purpose:'read'})
   const guard=and(scope.rowPredicate,...scope.currentAuthorityGuards)
   const rows=await db.prepare(`SELECT ${identifier(table.idColumn)} AS id FROM ${identifier(table.table.tableId)} WHERE ${identifier(table.idColumn)} IN (SELECT value FROM json_each(?)) AND ${identifier(table.lifecycleColumn)}<>'deleted' AND (${guard.sql})`)
    .bind(JSON.stringify([...new Set(entries.map(({ref})=>ref.recordId))]),...guard.values).all<{id:string}>()
   const ids=new Set(rows.results.map(row=>row.id))
   for(const {index,ref} of entries)if(ids.has(ref.recordId))visible[index]=ref
  }catch(error){
   if(!(error instanceof Error&&'code'in error&&['forbidden','not_found','grant_revoked','grant_expired'].includes(String(error.code))))throw error
  }
 }
 return visible
}
