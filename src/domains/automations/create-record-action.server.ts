import type {CellValue,Ref} from '../../contracts/primitives'
import type {CommandRegistry} from '../../core/registry/commands'
import {canonicalHash} from '../admission/canonical'
import type {SqlPredicate} from '../admission/ports'
import {identifier,trustedPredicate} from '../admission/sql.server'
import {AuthorityError} from '../authority/errors'
import type {PolicyPort,PolicyScope,RequestContext} from '../authority/ports'
import {schemaGuard} from '../records/change.server'
import {RECORD_SCHEMA_ENTITY_ID,type Field,type RecordRow} from '../records/contracts'
import type {DescriptorRegistry,EntityDescriptor} from '../records/descriptors.server'
import type {createRecordReader} from '../records/query.server'
import {validateCell} from '../records/validators'
import {canCopyField,copiedChoices,type CreateRecordAction} from './create-record-mapping'

type Dependencies={policy:PolicyPort;descriptors:DescriptorRegistry}

function requireSourceField(scope:PolicyScope,source:EntityDescriptor,fieldId:string,destination:Field){
 const field=source.fields.get(fieldId)?.field
 if(!field||!scope.readableFieldIds.includes(fieldId))
  throw new AuthorityError('forbidden','Mapped fields on the triggering record must be readable.')
 if(!canCopyField(field,destination))
  throw new AuthorityError('validation',`Choose a compatible source field for ${destination.label}.`,400)
}

export async function authorizeCreateRecordAction(deps:Dependencies,ctx:RequestContext,source:PolicyScope,action:CreateRecordAction) {
 const appId=source.appId,sourceDescriptor=deps.descriptors.get(appId,source.entityId)
 const target=deps.descriptors.list(appId).find(table=>table.schema.id===action.entityId)
 if(!target||target.writePolicy?.create===false)throw new AuthorityError('forbidden','Choose a destination table that allows creation in this base.')
 const scope=await deps.policy.scope(ctx,{appId,entityId:action.entityId,purpose:'read'})
 const guards=[...scope.currentAuthorityGuards,schemaGuard(target),schemaGuard(sourceDescriptor)]
 const fields=new Set(Object.keys(action.mappings)),readEntityIds=new Set<string>()
 for(const field of target.schema.fields){
  if(field.readOnly||field.type==='computed')continue
  if(field.required&&!fields.has(field.id)&&field.defaultValue===undefined)
   throw new AuthorityError('validation',`Map a value for ${field.label}.`,400)
  if(field.defaultValue!==undefined&&scope.writableFieldIds.includes(field.id))fields.add(field.id)
 }
 for(const fieldId of fields){
  const field=target.fields.get(fieldId)?.field,mapping=action.mappings[fieldId]
  if(!field||field.readOnly||field.type==='computed'||target.writePolicy?.protectedFieldIds?.includes(fieldId)||!scope.writableFieldIds.includes(fieldId))
   throw new AuthorityError('forbidden','Choose writable destination fields.')
  if(field.relation){
   if(field.relation.ownerAppId!==appId)throw new AuthorityError('forbidden','Mapped linked records must belong to this base.')
   const related=await deps.policy.scope(ctx,{appId,entityId:field.relation.entityId,purpose:'read'})
   guards.push(...related.currentAuthorityGuards)
   readEntityIds.add(field.relation.entityId)
  }
  if(mapping?.kind==='fixed')validateCell(field,mapping.value)
  if(mapping?.kind==='field')requireSourceField(source,sourceDescriptor,mapping.fieldId,field)
 }
 const permit=await deps.policy.authorize(ctx,{appId,action:'record.create',targetEntityId:action.entityId,expected:[],
  fieldIds:[...fields],cost:[],inputHash:await canonicalHash({appId,action})})
 return {source:sourceDescriptor,target,guards:[...guards,...permit.guards],readEntityIds}
}

export function mappedRecordValues(action:CreateRecordAction,source:EntityDescriptor,target:EntityDescriptor,readField:(id:string)=>CellValue|undefined):Record<string,CellValue> {
 return Object.fromEntries(Object.entries(action.mappings).map(([destination,mapping])=>{
  if(mapping.kind==='fixed')return [destination,mapping.value]
  const value=readField(mapping.fieldId)
  if(value===undefined)throw new AuthorityError('forbidden','A mapped field on the triggering record is unavailable.')
  const field=target.fields.get(destination)!.field
  if(value!==null&&(field.type==='select'||field.type==='multi_select')){
   const choices=copiedChoices(source.fields.get(mapping.fieldId)!.field,field)
   const translate=(value:unknown)=>{
    const choice=typeof value==='string'?choices?.get(value):undefined
    if(choice===undefined)throw new AuthorityError('validation',`A source choice has no matching option for ${field.label}.`,400)
    return choice
   }
   return [destination,Array.isArray(value)?value.map(translate):translate(value)]
  }
  return [destination,value]
 }))
}

export async function executeCreateRecordAction(deps:Dependencies&{commands:CommandRegistry;reader:ReturnType<typeof createRecordReader>},
 ctx:RequestContext,scope:PolicyScope,ref:Ref,action:CreateRecordAction,commandId:string,recordVersion:number,guards:readonly SqlPredicate[]) {
 const command=deps.commands.get('record.create')
 if(!command)throw new AuthorityError('unconfigured','Record creation is unavailable.',503)
 const source=deps.descriptors.get(ref.appId,ref.entityId),target=deps.descriptors.list(ref.appId).find(table=>table.schema.id===action.entityId)
 if(!target)throw new AuthorityError('forbidden','The destination table is unavailable in this base.')
 const sourceFields=new Set<string>()
 for(const [fieldId,mapping] of Object.entries(action.mappings))if(mapping.kind==='field'){
  const field=target.fields.get(fieldId)?.field
  if(!field)throw new AuthorityError('validation','A mapped destination field no longer exists.',400)
  requireSourceField(scope,source,mapping.fieldId,field)
  sourceFields.add(mapping.fieldId)
 }
 let record:RecordRow|undefined
 if(sourceFields.size){
  const raw=await deps.reader.raw(ctx,scope,ref)
  if(!raw)throw new AuthorityError('forbidden','The triggering record is unavailable.')
  if(raw[source.versionColumn]!==recordVersion)throw new AuthorityError('version_conflict','The triggering record changed before the mapping could run.',409)
  record=await deps.reader.render(ctx,scope,source,raw,[...sourceFields])
 }
 const versionGuard=trustedPredicate(`EXISTS(SELECT 1 FROM ${identifier(source.table.tableId)} WHERE ${identifier(source.idColumn)}=? AND ${identifier(source.versionColumn)}=? AND ${identifier(source.lifecycleColumn)}<>'deleted')`,[ref.recordId,recordVersion])
 const values=mappedRecordValues(action,source,target,id=>{
  const cell=record?.fields[id]
  return cell?.state==='value'?cell.value:undefined
 })
 const receipt=await command.execute(ctx,{commandId,expected:[{ref:{appId:ref.appId,entityId:RECORD_SCHEMA_ENTITY_ID,recordId:target.schema.id},version:target.schema.version}],
  input:{appId:ref.appId,entityId:target.schema.id,values}},[...guards,schemaGuard(source),versionGuard])
 return receipt.result.state==='committed'
  ? {state:'Complete' as const,result:{commandId,createdRecord:receipt.result.changed[0]?.ref}}
  : {state:'Unknown' as const,result:{commandId},errorCode:'admission_unknown'}
}
