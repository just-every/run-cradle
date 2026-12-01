import type {Field} from '../records/contracts'
import type {RecordAutomationAction} from './contracts'

export type CreateRecordAction=Extract<RecordAutomationAction,{kind:'create_record'}>

export function canCopyField(source:Field,destination:Field) {
 const sourceType=source.type==='computed'?source.resultType:source.type
 if(sourceType!==destination.type)return false
 if(destination.type==='relation')return !!source.relation&&source.relation.ownerAppId===destination.relation?.ownerAppId&&
  source.relation.entityId===destination.relation.entityId&&source.relation.cardinality===destination.relation.cardinality
 return true
}
