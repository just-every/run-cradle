import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {RECORD_SCHEMA_ENTITY_ID} from '../../src/domains/records/contracts.ts'

export async function createRecordAutomationFixture(h){
 const appId=createUlid(),source=createUlid(),destination=createUlid(),sourceName=createUlid(),targetName=createUlid(),status=createUlid()
 const sourceChoice=createUlid(),targetChoice=createUlid(),sourceOption=createUlid(),targetOption=createUlid()
 const text=(id,label,required)=>({id,label,type:'text',required,unique:false})
 const choice=(id,option)=>({id,label:'Priority',type:'select',required:false,unique:false,options:[{id:option,label:'High'}]})
 const draft={appId,name:'Mapped creation',tables:[
  {id:source,label:'Requests',primaryFieldId:sourceName,fields:[text(sourceName,'Request name',true),choice(sourceChoice,sourceOption)]},
  {id:destination,label:'Orders',primaryFieldId:targetName,fields:[text(targetName,'Order name',true),text(status,'Order status',false),choice(targetChoice,targetOption)]},
 ]}
 const preview=(await h.request('/api/v1/records/schema-preview',{method:'POST',body:draft})).data
 await h.request('/api/v1/commands/release.adopt',{method:'POST',body:{commandId:createUlid(),expected:[],input:{kind:'manual_schema',previewId:preview.id}}})
 const schemas=(await h.request(`/api/v1/apps/${appId}/entities`)).data.items
 const create=async name=>(await h.request('/api/v1/commands/record.create',{method:'POST',body:{
  commandId:createUlid(),expected:[{ref:{appId,entityId:RECORD_SCHEMA_ENTITY_ID,recordId:source},version:schemas.find(table=>table.id===source).version}],
  input:{appId,entityId:source,values:{[sourceName]:name,[sourceChoice]:sourceOption}},
 }})).data
 const orders=async()=>(await h.request(`/api/v1/apps/${appId}/entities/${destination}/query`,{method:'POST',body:{limit:100}})).data.items
 const runs=async id=>(await h.request(`/api/user-automations/${id}/runs`)).data.runs
 return {appId,source,destination,sourceName,targetName,status,sourceChoice,targetChoice,targetOption,draft,create,orders,runs}
}

export async function verifyAutomationCreateRecord(h){
 const {appId,source,destination,sourceName,targetName,status,sourceChoice,targetChoice,targetOption,draft,create,orders,runs}=await createRecordAutomationFixture(h)
 const action={kind:'create_record',entityId:destination,mappings:{
  [targetName]:{kind:'field',fieldId:sourceName},
  [status]:{kind:'fixed',value:'Awaiting review'},
  [targetChoice]:{kind:'field',fieldId:sourceChoice},
 }}
 const save=(expectedStatus,changes={})=>h.request('/api/user-automations',{status:expectedStatus,method:'POST',body:{
  commandId:createUlid(),expiresAt:new Date(Date.now()+86400000).toISOString(),
  definition:{name:'Create order from request',appId,entityId:source,event:'created',enabled:true,actions:[{...action,...changes}]},
 }})
 await save(403,{entityId:h.entityId})
 await save(400,{mappings:{...action.mappings,[targetName]:{kind:'fixed',value:null}}})
 const automation=(await save(201)).data.result.value
 const started=await create('Original request')
 await h.patch(started.value,{[sourceName]:'Field value when the action ran'})
 await h.tick(started.commandId)
 await h.tick(started.commandId)
 const [firstRun,...extra]=await runs(automation.id)
 assert.equal(extra.length,0)
 assert.equal(firstRun.state,'Complete',JSON.stringify(firstRun))
 const [order,...duplicates]=await orders()
 assert.equal(duplicates.length,0,'Repeated trigger delivery writes exactly one order')
 assert.equal(order.fields[targetName].value,'Field value when the action ran')
 assert.equal(order.fields[status].value,'Awaiting review')
 assert.equal(order.fields[targetChoice].value,targetOption,'Copy choices into the destination field’s option identities')
 assert.deepEqual(firstRun.actions[0].createdRecord,order.ref)
 const step=await h.db.prepare('SELECT idempotency_key FROM launch_automation_actions WHERE run_id=?').bind(firstRun.id).first()
 const audit=await h.db.prepare("SELECT subject_json FROM admission_audit WHERE command_id=? AND action='record.create'").bind(step.idempotency_key).all()
 assert.deepEqual(audit.results.map(row=>JSON.parse(row.subject_json)),[order.ref])

 for(const fieldId of [sourceChoice,status]){
  const changed=structuredClone(draft)
  for(const table of changed.tables)table.fields=table.fields.filter(field=>field.id!==fieldId)
  const impact=(await h.request('/api/v1/records/schema-preview',{method:'POST',body:changed})).data.impacts
  assert.ok(impact.some(table=>table.refusals?.some(reason=>reason.includes('Create order from request')&&reason.includes(fieldId))))
 }

 // Reproduce a Worker interruption after the native commit, before the run result is saved.
 await h.db.batch([
  h.db.prepare("UPDATE launch_automation_actions SET state='Running',started_at=?,finished_at=NULL,result_json=NULL WHERE run_id=?").bind(Date.now()-61000,firstRun.id),
  h.db.prepare("UPDATE automation_runs SET state='Running',finished_at=NULL WHERE id=?").bind(firstRun.id),
 ])
 await h.tick(started.commandId)
 const recovered=(await runs(automation.id)).find(run=>run.id===firstRun.id)
 assert.equal(recovered.state,'Complete')
 assert.deepEqual(recovered.actions[0].createdRecord,order.ref)
 assert.equal((await orders()).length,1)

 const route=`/api/user-automations/${automation.id}/test`,input={commandId:createUlid(),recordId:started.value.id,event:'created'}
 const dry=(await h.request(route,{method:'POST',body:input})).data
 assert.equal(dry.state,'Complete')
 assert.equal(dry.steps[0].output.table,'Orders')
 assert.equal((await orders()).length,1)
 const liveInput={...input,commandId:createUlid(),live:{previewId:dry.id,effects:dry.confirmationEffects}}
 const live=(await h.request(route,{method:'POST',body:liveInput})).data
 assert.equal(live.state,'Complete',JSON.stringify(live))
 await h.request(route,{method:'POST',body:liveInput})
 assert.equal((await orders()).length,2,'Live test replay also writes once')
 assert.deepEqual((await runs(automation.id)).find(run=>run.id===live.id).actions[0].createdRecord,live.steps[0].output.result.createdRecord)

 const policy=await h.db.prepare('SELECT p.id,p.rules_json FROM authority_policies p JOIN authority_memberships m ON m.policy_id=p.id WHERE m.app_id=? AND m.principal_id=?').bind(appId,h.operator).first()
 const original=JSON.parse(policy.rules_json)
 const setRules=rules=>h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules),policy.id).run()
 try{
  await setRules(original.map(rule=>rule.entityId===destination?{...rule,actions:rule.actions.filter(action=>action!=='record.create')}:rule))
  await save(403)
  const denied=await create('Request after destination write access was revoked')
  await h.tick(denied.commandId)
  await h.tick(denied.commandId)
  const cancelled=(await runs(automation.id)).find(run=>run.recordId===denied.value.id)
  assert.equal(cancelled.state,'Cancelled',JSON.stringify(cancelled))
  assert.equal(cancelled.errorCode,'grant_revoked')
  assert.equal((await orders()).length,2,'Destination write revocation leaves the orders unchanged')

  await setRules(original.filter(rule=>rule.entityId!==destination))
  assert.equal((await runs(automation.id)).find(run=>run.id===firstRun.id).actions[0].createdRecord,undefined)
  assert.equal((await runs(automation.id)).find(run=>run.id===live.id).actions[0].createdRecord,undefined)
  const hidden=(await h.request(route,{method:'POST',body:liveInput})).data
  assert.equal(hidden.steps[0].output.result.createdRecord,undefined)
 }finally{
  await setRules(original)
  await h.request(`/api/user-automations/${automation.id}/disable`,{method:'POST',body:{commandId:createUlid(),version:automation.version}})
 }
}
