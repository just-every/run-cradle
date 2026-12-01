import type {RecordAutomationDefinition} from './contracts'
import type {EntityDescriptor} from '../records/descriptors.server'
import type {PolicyScope,RequestContext} from '../authority/ports'
import type {createRecordMetadata} from '../records/metadata.server'
import type {SqlPredicate} from '../admission/ports'
import {AdmissionError} from '../admission/errors'
import {AuthorityError} from '../authority/errors'
import {identifier} from '../admission/sql.server'
import {offsetCalendarDate} from './schedule-clock'
export async function validateAutomationTrigger(db:D1Database,metadata:Pick<ReturnType<typeof createRecordMetadata>,'formGuard'>,ctx:RequestContext,definition:RecordAutomationDefinition,d:EntityDescriptor,scope:PolicyScope):Promise<SqlPredicate[]>{
 const trigger=definition.trigger;if(!trigger)return []
 if(trigger.kind==='fields_updated'){
  if(definition.event!=='updated'||trigger.fieldIds.some(id=>!d.fields.has(id)||!scope.readableFieldIds.includes(id)))throw new AuthorityError('forbidden','Choose readable fields on an updated-record trigger.')
 }else if(trigger.kind==='date_offset'){
  if(d.fields.get(trigger.fieldId)?.field.type!=='date'||!scope.readableFieldIds.includes(trigger.fieldId))throw new AuthorityError('forbidden','Choose a readable date field.')
  try{offsetCalendarDate(ctx.now.slice(0,10),trigger.offsetDays)}catch{throw new AuthorityError('validation','Date offset is outside the supported calendar.',400)}
 }else if(trigger.kind==='form_submitted'){
  const unavailable=()=>new AuthorityError('not_found','Choose an available record creation form for this table.',404)
  const {form,guard}=await metadata.formGuard(ctx,trigger.formId).catch(error=>{
   if((error instanceof AdmissionError||error instanceof AuthorityError)&&['not_found','forbidden'].includes(error.code))throw unavailable()
   throw error
  })
  if(form.appId!==definition.appId||form.entityId!==definition.entityId||form.submitAction!=='record.create')throw unavailable()
  return [guard]
 }else{
  if(!await db.prepare(`SELECT 1 FROM ${identifier(d.table.tableId)} WHERE ${identifier(d.idColumn)}=? AND ${identifier(d.lifecycleColumn)}<>'deleted' AND (${scope.rowPredicate.sql})`).bind(trigger.recordId,...scope.rowPredicate.values).first())throw new AuthorityError('forbidden','Choose a currently readable schedule record.')
 }
 return []
}
export function automationTriggerConfig(definition:RecordAutomationDefinition){
 const trigger=definition.trigger
 const event=trigger?.kind==='schedule'?'scheduled':trigger?.kind==='date_offset'||trigger?.kind==='form_submitted'?trigger.kind:definition.event
 return {appId:definition.appId,entityId:definition.entityId,event,...trigger}
}
