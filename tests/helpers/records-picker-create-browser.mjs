import assert from 'node:assert/strict'
import {expect} from '@playwright/test'
import {createUlid} from '../../src/core/shared/ids.ts'
import {relationFixture} from './records-browser-relations.mjs'

export async function pickerCreateBrowser(page,h){
 const {appId,parentId,childId,recordId,linkId,titleId,policyId,rules,refs} = await relationFixture(h,{
  targetLabel:'Vendors',targetField:'Vendor name',sourceLabel:'Orders',linkLabel:'Vendor',role:'editor',
 })
 const detailPath = `/api/v1/apps/${appId}/entities/${parentId}/records/${recordId}`
 const get = async path => {
  const response = await page.request.get(h.origin+path)
  assert.equal(response.status(),200)
  return (await response.json()).data
 }
 const order = () => get(detailPath).then(data=>data.record)
 const ref = {appId,entityId:parentId,recordId}
 const setPolicy = next => h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(next),policyId).run()
 const search = page.getByRole('searchbox',{name:'Search linked records'})
 const create = page.getByRole('button',{name:'Create new vendor',exact:true})
 const open = async () => {
  await page.goto(`${h.origin}/app/records/${appId}/${parentId}/${recordId}`)
  await page.getByRole('button',{name:'Edit record',exact:true}).click()
  await search.waitFor()
 }
 const draft = async name => {
  await search.fill(name)
  await expect(page.getByText('No matching permitted linked records.')).toBeVisible()
  await create.click()
  await page.getByRole('group',{name:'New linked record in Vendors'}).getByLabel('Vendor name *',{exact:true}).fill(name)
 }
 const save = async status => {
  const response = page.waitForResponse(response=>response.url().endsWith('/api/v1/commands/record.create-linked'))
  await page.getByRole('button',{name:'Save record',exact:true}).click()
  const result = await response
  assert.equal(result.status(),status,await result.text())
  return {commandId:result.request().postDataJSON().commandId,body:await result.json()}
 }
 const audit = async id => (await h.db.prepare('SELECT action FROM admission_audit WHERE command_id=? ORDER BY action').bind(id).all()).results.map(fact=>fact.action)
 const commandHeaders = async () => ({origin:h.origin,'x-csrf-token':(await (await page.request.get(h.origin+'/auth/csrf')).json()).csrfToken})
 const candidateNames = async () => {
  const response = await page.request.post(`${h.origin}/api/v1/apps/${appId}/entities/${childId}/query`,{headers:await commandHeaders(),data:{}})
  assert.equal(response.status(),200,await response.text())
  return (await response.json()).data.items.map(row=>Object.values(row.fields)[0].value).sort()
 }

 await open()
 await draft('Vendor from the picker')
 assert.deepEqual(await candidateNames(),[refs[0].name],'Staging a vendor makes no separate write')
 const success = await save(200)
 const committed = success.body.data.value
 await expect(page.getByRole('link',{name:'Vendor from the picker',exact:true})).toBeVisible()
 assert.deepEqual(await audit(success.commandId),['record.create','record.patch'])
 assert.equal((await order()).fields[linkId].value.recordId,committed.fields[linkId].value.recordId)
 assert.deepEqual(await candidateNames(),[refs[0].name,'Vendor from the picker'])

 await open()
 await draft('Stale vendor')
 const concurrent = await page.request.post(h.origin+'/api/v1/commands/record.patch',{
  headers:await commandHeaders(),data:{commandId:createUlid(),expected:[{ref,version:committed.version}],input:{ref,changes:{[titleId]:'Updated elsewhere'}}},
 })
 assert.equal(concurrent.status(),200,await concurrent.text())
 const stale = await save(409)
 assert.equal(stale.body.error.code,'version_conflict')
 await expect(page.getByText('The record changes were not saved. Review the current values.')).toBeVisible()
 assert.deepEqual(await audit(stale.commandId),[])
 assert.deepEqual((await order()).fields[linkId],committed.fields[linkId])
 assert.deepEqual(await candidateNames(),[refs[0].name,'Vendor from the picker'])
 await expect(page.getByRole('cell',{name:'Create and link a new record',exact:true})).toBeVisible()
 await page.getByRole('button',{name:`I reviewed version ${committed.version+1}; keep my edits`,exact:true}).click()
 const retried = await save(200)
 await expect(page.getByRole('link',{name:'Stale vendor',exact:true})).toBeVisible()
 assert.deepEqual(await audit(retried.commandId),['record.create','record.patch'])
 const retriedOrder = await order()
 assert.equal(retriedOrder.fields[titleId].value,'Updated elsewhere')
 assert.deepEqual(retriedOrder.fields[linkId],retried.body.data.value.fields[linkId])

 await open()
 await draft('Denied vendor')
 await setPolicy(rules.map(rule=>rule.entityId===childId ? {...rule,actions:rule.actions.filter(action=>action!=='record.create')} : rule))
 const denied = await save(403)
 assert.deepEqual(await audit(denied.commandId),[])
 assert.deepEqual((await order()).fields[linkId],retriedOrder.fields[linkId])
 assert.deepEqual(await candidateNames(),[refs[0].name,'Stale vendor','Vendor from the picker'])
 await open()
 await expect(page.getByRole('radio',{name:'Vendor from the picker',exact:true})).toBeVisible()
 await expect(create).toHaveCount(0)
}
