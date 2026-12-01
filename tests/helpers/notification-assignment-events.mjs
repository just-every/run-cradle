import {createUlid} from '../../src/core/shared/ids.ts'
import {RECORD_SCHEMA_ENTITY_ID} from '../../src/domains/records/contracts.ts'

/** Exercise the real native assignment producer for both matrix recipients. */
export async function assignmentEvents({h, actor, other, raw, request, width, phase}) {
 const appId=createUlid(),entityId=createUlid(),titleId=createUlid(),assigneeId=createUlid()
 const {data:preview}=await raw('/api/v1/records/schema-preview',{appId,name:`Assignment matrix ${width}-${phase}`,tables:[{
  id:entityId,label:'Tasks',primaryFieldId:titleId,fields:[
   {id:titleId,label:'Task',type:'text',required:true,unique:false},
   {id:assigneeId,label:'Assignee',type:'person',required:false,unique:false},
  ],
 }]})
 await request(h.ownerSession,'release.adopt',{kind:'manual_schema',previewId:preview.id})
 for(const [principalId,role] of [[actor.id,'editor'],[other.id,'read-only']]){
  await raw(`/api/v1/records/bases/${appId}/collaborators`,{commandId:createUlid(),principalId,role,version:0})
 }
 const {data:schema}=await raw(`/api/v1/apps/${appId}/entities/${entityId}`)
 const expected=[{ref:{appId,entityId:RECORD_SCHEMA_ENTITY_ID,recordId:entityId},version:schema.version}]
 const subjects=[]
 for(const [index,operatorId] of [h.owner,other.id].entries()){
  const row=await request(actor.session,'record.create',{appId,entityId,values:{[titleId]:`Matrix task ${index+1}`,[assigneeId]:operatorId}},expected)
  subjects.push(row.id)
 }
 return subjects
}
