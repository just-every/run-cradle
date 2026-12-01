import type { Field } from '../contracts'
import type { SchemaDraft } from '../manual/contracts'
import { recordButtonValue, validateCell } from '../validators'
import { validateFieldConfiguration,validateTableRules } from '../validation-schema'
import type { CsvCorrespondence } from './correspondence-format'
import type { PreparedSource, ImportIdentities } from './contracts'
import { remapFieldValue,remapRecordButtons,remapValidationRules } from './metadata-remap'
import { ImportInputError } from './input-error'
import { canonical,stableOptionId } from './format'

/** Schema metadata remains a review proposal until the byte-bound correspondence is accepted. */
export function validateCsvMetadata(data:CsvCorrespondence){
 const identities=new Set(data.tables.flatMap(t=>[t.id,...t.columns.map(c=>c.id),...t.rows.map(r=>r.id)]))
 if(data.baseId){if(identities.has(data.baseId))throw new ImportInputError('correspondence.json: duplicate base identity');identities.add(data.baseId)}
 for(const table of data.tables){
  const fields:Field[]=table.columns.map(c=>({id:c.id,label:c.key,type:c.type==='computed'?'text':c.type,required:c.required,unique:c.unique,...(c.relation?{relation:{ownerAppId:data.baseId!,entityId:c.relation.tableId,cardinality:c.relation.cardinality,onDelete:c.relation.onDelete}}:{}),...(c.options?{options:c.options}:{}),...(c.validation?{validation:c.validation}:{}),...(c.numberFormat?{numberFormat:c.numberFormat}:{}),...(c.notifyOnAssignment!==undefined?{notifyOnAssignment:c.notifyOnAssignment}:{}),...(c.defaultValue!==undefined?{defaultValue:c.defaultValue}:{})}))
  for(const field of fields){
   for(const option of field.options??[]){if(identities.has(option.id))throw new ImportInputError('correspondence.json: duplicate option identity');identities.add(option.id)}
   if(field.options&&['select','multi_select'].includes(field.type)&&(!field.options.length||new Set(field.options.map(o=>o.label)).size!==field.options.length))throw new ImportInputError('correspondence.json: invalid select options')
   if(field.options&&!['select','multi_select'].includes(field.type))throw new ImportInputError('correspondence.json: options require a select field')
   try{validateFieldConfiguration(field,validateCell)}catch(error){throw new ImportInputError(`correspondence.json: ${field.label}: ${(error as Error).message}`)}
  }
  for(const rule of table.validationRules??[]){if(identities.has(rule.id))throw new ImportInputError('correspondence.json: duplicate rule identity');identities.add(rule.id)}
  for(const button of table.recordButtons??[]){
   if(identities.has(button.id))throw new ImportInputError('correspondence.json: duplicate button identity')
   identities.add(button.id)
   const column=table.columns.find(column=>column.id===button.fieldId),field=fields.find(field=>field.id===button.fieldId)
   if(!column||!field||column.type==='computed')throw new ImportInputError(`correspondence.json: ${button.label}: target field is unavailable in this table`)
   try{if(canonical(recordButtonValue(field,button.value))!==canonical(button.value))throw new Error('Configured value is not canonical')}
   catch(error){throw new ImportInputError(`correspondence.json: ${button.label}: ${(error as Error).message}`)}
  }
  try{validateTableRules({fields,validationRules:table.validationRules},validateCell)}catch(error){throw new ImportInputError(`correspondence.json: ${(error as Error).message}`)}
 }
}
export function restoreCsvMetadata(source:PreparedSource,ids:ImportIdentities,draft:SchemaDraft,accepted:boolean){
 if(!accepted||!source.csvCorrespondence)return
 const data=source.csvCorrespondence,map=new Map<string,string>()
 if(data.baseId)map.set(data.baseId,ids.appId)
 for(const table of data.tables){const identity=ids.tables[table.filename];map.set(table.id,identity.entityId)
  for(const row of table.rows)map.set(row.id,identity.records[`row-${row.ordinal}`])
  for(const column of table.columns){map.set(column.id,identity.fields[column.key]);for(const option of column.options??[]){const id=identity.options[column.key]?.[option.label];if(!id)throw new ImportInputError('CSV option mapping differs from accepted correspondence');map.set(option.id,id)}}
  for(const button of table.recordButtons??[]){const target=stableOptionId(ids.appId,table.filename,'record-button',button.id);(ids.recordButtons??={})[button.id]=target;map.set(button.id,target)}
  for(const rule of table.validationRules??[]){const target=stableOptionId(ids.appId,table.filename,'validation-rule',rule.id);(ids.validationRules??={})[rule.id]=target;map.set(rule.id,target)}
 }
 for(const table of data.tables){const target=draft.tables.find(t=>t.id===map.get(table.id))!
  for(const column of table.columns){const field=target.fields.find(f=>f.id===map.get(column.id));if(!field)continue
   if(column.validation)field.validation=structuredClone(column.validation)
   if(column.notifyOnAssignment!==undefined)field.notifyOnAssignment=column.notifyOnAssignment
   if(column.defaultValue!==undefined)field.defaultValue=remapFieldValue(field,column.defaultValue,map)
  }
  if(table.recordButtons){
   const labels=new Set(target.fields.map(field=>field.label))
   target.recordButtons=remapRecordButtons(table.recordButtons,table.columns,map)
   for(const button of target.recordButtons){
    if(labels.has(button.label)||!target.fields.some(field=>field.id===button.fieldId))throw new ImportInputError(`${button.label}: the accepted CSV mapping must retain its target field and a unique button label`)
    labels.add(button.label)
   }
  }
  if(table.validationRules)target.validationRules=remapValidationRules(table.validationRules,table.columns.map(c=>({id:c.id,type:c.type})),map)
 }
}
