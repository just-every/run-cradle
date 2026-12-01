import assert from 'node:assert/strict'
import {setTimeout} from 'node:timers/promises'
import {createUlid} from '../../src/core/shared/ids.ts'
import {saveAutomationForm} from './automation-form-fixture.mjs'

export async function automationFormJourney(h){
 const selected=await saveAutomationForm(h,'Review intake'),other=await saveAutomationForm(h,'Other intake')
 const title='Review intake submitted'
 const definition={name:'Notify on review intake',appId:h.appId,entityId:h.entityId,event:'created',enabled:true,
  trigger:{kind:'form_submitted',formId:selected.form.id},actions:[{kind:'notify',operatorId:h.operator,title}]}
 const save=(definition,status)=>h.request('/api/user-automations',{method:'POST',status,body:{
  commandId:createUlid(),expiresAt:new Date(Date.now()+86400000).toISOString(),definition,
 }})
 await save({...definition,trigger:{kind:'form_submitted',formId:createUlid()}},404)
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
