import type {Field} from '../records/contracts'
import type {RecordAutomationAction} from './contracts'

export type CreateRecordAction=Extract<RecordAutomationAction,{kind:'create_record'}>

export function copiedChoices(source:Field,destination:Field):Map<string,string>|undefined {
 const options=source.options??[],targets=destination.options??[]
 if(!options.length)return
 const choices=new Map<string,string>(),used=new Set<string>()
 const byId=new Map(targets.map(option=>[option.id,option]))
 const byLabel=new Map<string,string|null>()
 for(const option of targets)byLabel.set(option.label,byLabel.has(option.label)?null:option.id)
 for(const option of options){
  const match=byId.get(option.id)?.id??byLabel.get(option.label)
  if(!match||used.has(match))return
  choices.set(option.id,match)
  used.add(match)
 }
 return choices
}

export function canCopyField(source:Field,destination:Field) {
 const sourceType=source.type==='computed'?source.resultType:source.type
 if(sourceType!==destination.type)return false
 if(destination.type==='relation')return !!source.relation&&source.relation.ownerAppId===destination.relation?.ownerAppId&&
  source.relation.entityId===destination.relation.entityId&&source.relation.cardinality===destination.relation.cardinality
 if(destination.type==='select'||destination.type==='multi_select')return copiedChoices(source,destination)!==undefined
 return true
}
