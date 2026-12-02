import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {saveAutomationForm} from './automation-form-fixture.mjs'

export async function automationFormBrowser(page,h,journey,width){
 const title=`Review intake ${width}`,name=`Notify on intake ${width}`
 const {form}=await saveAutomationForm(h,title)
 const {form:replacement}=await saveAutomationForm(h,`Updated intake ${width}`)
 await page.goto(h.origin+'/app/automations')
 const panel=page.getByRole('region',{name:'Record automations'})
 await panel.getByLabel('Application').selectOption(h.appId)
 await panel.getByLabel('Record type').selectOption(h.entityId)
 await panel.getByRole('button',{name:'New automation',exact:true}).click()

 const editor=panel.getByRole('form',{name:'Automation definition'})
 await editor.getByLabel('Automation name').fill(name)
 await editor.getByLabel('When').selectOption({label:'A form is submitted'})
 await editor.getByLabel('Saved form').selectOption({label:title})
 await editor.getByLabel(/^Recipient/).selectOption(h.operator)
 const saved=page.waitForResponse(response=>response.url().endsWith('/api/user-automations')&&response.request().method()==='POST')
 await editor.getByRole('button',{name:'Save automation',exact:true}).click()
 const response=await saved
 assert.equal(response.status(),201)
 const original=(await response.json()).data.result.value
 await panel.getByRole('button',{name:`Edit ${name}`,exact:true}).click()
 await editor.getByLabel('Saved form').locator(`option[value="${form.id}"]`).waitFor({state:'attached'})
 assert.equal(await editor.getByLabel('Saved form').inputValue(),form.id)
 await journey.capture('automation-form-picker')
 await editor.getByLabel('Saved form').selectOption(replacement.id)
 const edited=page.waitForResponse(result=>result.url().endsWith('/api/user-automations')&&result.request().method()==='POST')
 await editor.getByRole('button',{name:'Save automation',exact:true}).click()
 const update=await edited
 assert.equal(update.status(),201)
 const automation=(await update.json()).data.result.value
 assert.equal(automation.id,original.id)
 assert.equal(automation.definitionVersion,original.definitionVersion+1)

 await page.goto(`${h.origin}/app/forms/${replacement.id}`)
 await page.getByLabel(/^Name(?:\s*\*)?$/).fill(`Intake record ${width}`)
 const record=await journey.command(page.getByRole('button',{name:'Submit',exact:true}),'form.submit')
 const worker=await h.runtime.getWorker()
 await worker.scheduled({cron:'* * * * *'})
 const {runs}=(await h.request(`/api/user-automations/${automation.id}/runs`)).data
 assert.equal(runs[0]?.recordId,record.id)
 assert.equal(runs[0].definitionVersion,automation.definitionVersion)
 await page.goto(h.origin+runs[0].href)
 await page.locator(`#run-${runs[0].id}`).getByText('Complete',{exact:true}).waitFor()
 await journey.capture('automation-form-complete')
 await h.request(`/api/user-automations/${automation.id}/disable`,{method:'POST',body:{commandId:createUlid(),version:automation.version}})
}
