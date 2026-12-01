import assert from 'node:assert/strict'
import path from 'node:path'
import {createUlid} from '../../src/core/shared/ids.ts'

export async function automationControlBrowser(page,h,journey,width,output){
 const name=`synthetic-cradle-121 control ${width}`,triggerName=`${name} approved`,updatedName=`${name} processed`,prefix=`synthetic-cradle-122 ${width} repeat`
 const items=[]
 for(const letter of ['A','B','C'])items.push((await h.create(`${prefix} active ${letter}`)).record)
 const excluded=(await h.create(`${prefix} retired`)).record
 const panel=page.getByRole('region',{name:'Record automations'})
 const form=panel.getByRole('form',{name:'Automation definition'})
 const group=(scope,name)=>scope.getByRole('group',{name,exact:true})
 const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
 const condition=()=>group(form,'Step 1 · Conditional step')
 const branch=()=>group(form,'Step 2 · Branch')
 const repeat=()=>group(form,'Step 3 · Repeat')
 const requiredName=/^Name(?:\s*\*)?$/
 const setFilter=async(scope,fieldId,operator,label,value)=>{
  await scope.getByLabel('Field',{exact:true}).selectOption(fieldId)
  await scope.getByLabel('Condition',{exact:true}).selectOption(operator)
  await scope.getByLabel(label,{exact:true}).fill(value)
 }
 const setUpdate=async(scope,value,{index=1,fieldId=h.statusId,label='Status'}={})=>{
  const action=group(scope,`Action ${index}`)
  await action.getByLabel('Action',{exact:true}).selectOption('update')
  await action.getByLabel('Field to update',{exact:true}).selectOption(fieldId)
  await action.getByLabel(label,{exact:true}).fill(value)
 }
 const save=async()=>{
  const pending=page.waitForResponse(response=>response.url().endsWith('/api/user-automations')&&response.request().method()==='POST')
  await button(form,'Save automation').click()
  const response=await pending
  const body=await response.json()
  assert.equal(response.status(),201,JSON.stringify(body))
  await form.waitFor({state:'detached'})
  return body.data.result.value
 }
 const open=async()=>{
  await page.goto(h.origin+'/app/automations')
  await page.waitForFunction(()=>window.__TSR_ROUTER__?.state.location.pathname==='/app/automations')
  await panel.getByLabel(/^Application/).selectOption(h.appId)
 }

 await open()
 await panel.getByLabel(/^Record type/).selectOption(h.entityId)
 await button(panel,'New automation').click()
 await form.getByLabel('Automation name',{exact:true}).fill(name)
 await button(form,'Add conditional step').click()
 await button(form,'Remove step 1').click()
 await button(form,'Add branch').click()
 await button(form,'Add repeat').click()
 await setFilter(group(condition(),'Run actions when'),h.nameId,'eq','Name',`${name} draft`)
 await setUpdate(condition(),'eligible')
 await button(condition(),'Add action').click()
 await setUpdate(condition(),updatedName,{index:2,fieldId:h.nameId,label:requiredName})
 await button(group(condition(),'Action 2'),'Move up').click()
 await setFilter(group(group(branch(),'Path 1'),'Match this path when'),h.statusId,'eq','Status','eligible')
 await setUpdate(group(branch(),'Path 1'),'first path')
 await button(branch(),'Add path').click()
 await setFilter(group(group(branch(),'Path 2'),'Match this path when'),h.nameId,'eq','Name',updatedName)
 await setUpdate(group(branch(),'Path 2'),'second path')
 await button(branch(),'Add otherwise').click()
 await setUpdate(group(branch(),'Otherwise'),'otherwise')
 await setFilter(group(repeat(),'Find records where'),h.nameId,'contains','Name',`${prefix} retired`)
 await setUpdate(repeat(),'item complete')
 const saved=await save()

 await open()
 await button(panel,`Edit ${name}`).click()
 const conditionFilter=group(condition(),'Run actions when')
 const firstPath=group(branch(),'Path 1'),secondPath=group(branch(),'Path 2')
 const branchFilter=group(firstPath,'Match this path when')
 const repeatFilter=group(repeat(),'Find records where')
 assert.equal(await conditionFilter.getByLabel('Name',{exact:true}).inputValue(),`${name} draft`)
 assert.equal(await group(condition(),'Action 1').getByLabel(requiredName).inputValue(),updatedName)
 assert.equal(await branchFilter.getByLabel('Status',{exact:true}).inputValue(),'eligible')
 assert.equal(await group(secondPath,'Match this path when').getByLabel('Name',{exact:true}).inputValue(),updatedName)
 assert.equal(await group(group(branch(),'Otherwise'),'Action 1').getByLabel('Status',{exact:true}).inputValue(),'otherwise')
 assert.equal(await repeatFilter.getByLabel('Condition',{exact:true}).inputValue(),'contains')
 assert.equal(await repeatFilter.getByLabel('Name',{exact:true}).inputValue(),`${prefix} retired`)
 await conditionFilter.getByLabel('Name',{exact:true}).fill(triggerName)
 await group(condition(),'Action 2').getByLabel('Status',{exact:true}).fill('priority')
 await branchFilter.getByLabel('Status',{exact:true}).fill('priority')
 await repeatFilter.getByLabel('Name',{exact:true}).fill(`${prefix} active`)
 await button(secondPath,'Move up').click()
 await button(group(branch(),'Path 1'),'Move down').click()
 assert.equal(await branchFilter.getByLabel('Status',{exact:true}).inputValue(),'priority')
 await journey.capture('automation-control-editor')
 await branch().screenshot({path:path.join(output,`automation-control-branch-detail-${width}.png`)})
 const edited=await save()
 assert.equal(edited.id,saved.id)
 assert.equal(edited.definitionVersion,saved.definitionVersion+1)

 await page.goto(`${h.origin}/app/records/${h.appId}/${h.entityId}`)
 await button(page,'New record').click()
 await page.getByLabel(requiredName).fill(triggerName)
 const trigger=await journey.command(button(page,'Save record'),'record.create')
 const worker=await h.runtime.getWorker()
 let run
 for(let attempt=0;attempt<10;attempt++){
  await worker.scheduled({cron:'* * * * *'})
  run=(await h.request(`/api/user-automations/${saved.id}/runs`)).data.runs.find(run=>run.recordId===trigger.id)
  if(run?.state==='Complete')break
 }
 assert.equal(run?.state,'Complete')
 assert.equal(run.definitionVersion,edited.definitionVersion)
 assert.deepEqual(run.actions.slice(0,5).map(action=>action.state),['Complete','Complete','Complete','Skipped','Skipped'])
 const readStatus=async record=>(await h.request(`/api/v1/apps/${h.appId}/entities/${h.entityId}/records/${record.id}`)).data.record.fields[h.statusId].value
 assert.equal(await readStatus(trigger),'first path','The condition enables the first of the two matching paths')
 for(const item of items)assert.equal(await readStatus(item),'item complete')
 assert.equal(await readStatus(excluded),null)
 await page.goto(h.origin+run.href)
 const article=page.locator(`#run-${run.id}`)
 const repeatLog=article.getByRole('region',{name:'Repeat item results'})
 await repeatLog.getByRole('heading',{name:'Repeat item results'}).waitFor()
 assert.deepEqual((await repeatLog.getByRole('listitem').allTextContents()).sort(),items.map(item=>`${item.id}: Complete`).sort())
 assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0)
 await journey.capture('automation-control-items')
 await article.screenshot({path:path.join(output,`automation-control-items-detail-${width}.png`)})
 await h.request(`/api/user-automations/${saved.id}/disable`,{method:'POST',body:{commandId:createUlid(),version:edited.version}})
}
