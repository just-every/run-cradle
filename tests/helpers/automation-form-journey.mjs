import assert from 'node:assert/strict'
import {setTimeout} from 'node:timers/promises'
import {createUlid} from '../../src/core/shared/ids.ts'
import {saveAutomationForm} from './automation-form-fixture.mjs'

async function assertFormCaptureRollsBack(h,submission,submit) {
 const {table,idColumn}=(await h.descriptors()).get(h.appId,h.entityId)
 const physicalTable=`"${table.tableId}"`
 const countRecords=async()=>(await h.db.prepare(`SELECT count(*) AS n FROM ${physicalTable}`).first()).n
 const before=await countRecords()
 // Fire only at the commit boundary, once both the record and the form capture exist.
 await h.db.prepare(`CREATE TRIGGER test_form_capture_rollback BEFORE UPDATE OF state ON command_admissions
  WHEN NEW.command_id='${submission.commandId}' AND NEW.state='committed' AND EXISTS (
   SELECT 1 FROM record_automation_events e JOIN ${physicalTable} r ON r."${idColumn}"=e.record_id
   WHERE e.command_id=NEW.command_id AND e.event='form_submitted'
  ) BEGIN SELECT RAISE(ABORT,'test form capture rollback'); END`).run()
 try {
  await submit(submission,500)
 } finally {
  await h.db.prepare('DROP TRIGGER test_form_capture_rollback').run()
 }
 assert.equal(await countRecords(),before,'Rollback removes the submitted record')
 for(const table of ['admission_events','record_automation_events','command_admissions']){
  assert.equal(await h.db.prepare(`SELECT 1 FROM ${table} WHERE command_id=?`).bind(submission.commandId).first(),null,
   `Rollback removes ${table} writes`)
 }
 await h.tick(submission.commandId)
}

export async function automationFormJourney(h){
 const selected=await saveAutomationForm(h,'Review intake'),other=await saveAutomationForm(h,'Other intake')
 const foreignAppId=createUlid(),foreignEntityId=createUlid(),foreignNameId=createUlid()
 const preview=(await h.request('/api/v1/records/schema-preview',{method:'POST',body:{
  appId:foreignAppId,name:'Separate intake',tables:[{id:foreignEntityId,label:'Intake',primaryFieldId:foreignNameId,
   fields:[{id:foreignNameId,label:'Name',type:'text',required:true,unique:false}]}],
 }})).data
 await h.request('/api/v1/commands/release.adopt',{method:'POST',body:{commandId:createUlid(),expected:[],input:{kind:'manual_schema',previewId:preview.id}}})
 const [foreignEntity]=(await h.request(`/api/v1/apps/${foreignAppId}/entities`)).data.items
 const foreign=await saveAutomationForm({...h,appId:foreignAppId,entityId:foreignEntityId,nameId:foreignNameId,entity:foreignEntity},'Separate intake form')
 const picker=`/api/user-automations/forms?appId=${h.appId}&entityId=${h.entityId}`
 assert.deepEqual((await h.request(picker)).data.forms,[
  {id:selected.form.id,title:selected.form.title},{id:other.form.id,title:other.form.title},
 ].sort((left,right)=>left.id.localeCompare(right.id)),'The picker returns only the selected table’s forms')
 const title='Review intake submitted'
 const definition={name:'Notify on review intake',appId:h.appId,entityId:h.entityId,event:'created',enabled:true,
  trigger:{kind:'form_submitted',formId:selected.form.id},actions:[{kind:'notify',operatorId:h.operator,title}]}
 const save=(definition,status)=>h.request('/api/user-automations',{method:'POST',status,body:{
  commandId:createUlid(),expiresAt:new Date(Date.now()+86400000).toISOString(),definition,
 }})
 const invalidForm=async formId=>{
  const {error:{code,message}}=await save({...definition,trigger:{kind:'form_submitted',formId}},404)
  return {code,message}
 }
 const missing=await invalidForm(createUlid())
 assert.deepEqual(await invalidForm(foreign.form.id),missing)
 // Even stale metadata from another base must be ignored before parsing a form.
 await h.db.prepare('UPDATE record_forms SET version=version+1 WHERE id=?').bind(foreign.form.id).run()
 try{
  assert.deepEqual(await invalidForm(foreign.form.id),missing)
 }finally{
  await h.db.prepare('UPDATE record_forms SET version=? WHERE id=?').bind(foreign.form.version,foreign.form.id).run()
 }
 await save({...definition,event:'updated'},400)
 const automation=(await save(definition,201)).data.result.value
 const history=async()=>(await h.request(`/api/user-automations/${automation.id}/runs`)).data.runs
 const submit=(body,status=200)=>h.request('/api/v1/commands/form.submit',{method:'POST',body,status})

 const rejected=selected.submission({})
 await submit(rejected,400)
 await h.tick(rejected.commandId)
 assert.deepEqual(await history(),[],'A rejected submission does not start a run')

 const different=other.submission({[h.nameId]:'Other form record'})
 assert.equal((await submit(different)).data.state,'committed')
 await h.tick(different.commandId)
 assert.deepEqual(await history(),[],'A different form on the same table does not start a run')

 const grid=await h.create('Grid record')
 await h.tick(grid.commandId)
 assert.deepEqual(await history(),[],'Ordinary record creation does not start a run')

 const matching=selected.submission({[h.nameId]:'Review form record'})
 await assertFormCaptureRollsBack(h,matching,submit)
 assert.deepEqual(await history(),[],'A rolled-back capture does not start a run')
 const committed=(await submit(matching)).data
 assert.equal(committed.state,'committed')
 assert.deepEqual((await submit(matching)).data,committed,'Replaying the submit returns the original receipt')
 await h.tick(matching.commandId)
 await h.tick(matching.commandId)
 let runs=await history()
 for(let attempt=0;attempt<40&&!runs.some(run=>run.state==='Complete');attempt++){
  await setTimeout(150)
  runs=await history()
 }
 assert.deepEqual(runs.map(run=>[run.recordId,run.state,run.actions.map(action=>action.state)]),[[committed.value.id,'Complete',['Complete']]])
 const {items}=(await h.request('/api/v1/notifications')).data
 assert.equal(items.filter(item=>item.title===title).length,1)
}
