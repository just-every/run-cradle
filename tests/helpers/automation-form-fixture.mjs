import {createUlid} from '../../src/core/shared/ids.ts'
import {RECORD_FORM_ENTITY_ID,RECORD_SCHEMA_ENTITY_ID} from '../../src/domains/records/contracts.ts'

export async function saveAutomationForm(h,title){
 const {appId,entityId,nameId,entity}=h
 const schemaRevision={ref:{appId,entityId:RECORD_SCHEMA_ENTITY_ID,recordId:entityId},version:entity.version}
 const form=(await h.request('/api/v1/commands/form.save',{method:'POST',body:{
  commandId:createUlid(),expected:[schemaRevision],input:{form:{appId,entityId,title,submitAction:'record.create',authenticated:true,
   fields:[{fieldId:nameId,label:'Name',help:'',required:true}]}},
 }})).data.value
 return {form,submission(values){return {
  commandId:createUlid(),expected:[schemaRevision,{ref:{appId,entityId:RECORD_FORM_ENTITY_ID,recordId:form.id},version:form.version}],
  input:{appId,entityId,formId:form.id,values},
 }}}
}
