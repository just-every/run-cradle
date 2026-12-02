import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'

export const juniperFile = new URL('../fixtures/base-transfer/juniper-airtable/juniper.airtable.json',import.meta.url)
export async function juniperTruth() {
 const bytes = await readFile(juniperFile)
 const {baseId,responses} = JSON.parse(bytes)
 const schema = JSON.parse(responses[`/v0/meta/bases/${baseId}/tables`])
 const roster = JSON.parse(responses[`/v0/meta/bases/${baseId}`])
 const tables = schema.tables.map(table=>({...table,records:Object.entries(responses)
  .filter(([path])=>path.split('?')[0]===`/v0/${baseId}/${table.id}`)
  .flatMap(([,body])=>JSON.parse(body).records)}))
 return {bytes,baseId,tables,roster,responses}
}

export function airtableClient(context, origin) {
 const send = (route,{form,...options}={})=>context.fetch(route,{...options,...(form?{multipart:form}:{}),maxRedirects:0})
 async function call(route, data) {
  const csrf = data===undefined?null:(await (await send('/auth/csrf')).json()).csrfToken
  const reply = await send(route,data===undefined?{}:{method:'POST',data,headers:{origin,'x-csrf-token':csrf}})
  const result = await reply.json()
  assert.equal(reply.status(),200,`${route} ${result.error?.code??''}`)
  return result.data
 }
 return {send,call}
}

function sourceValue(record,field) {
 return record.fields[field.id]??record.fields[field.name]
}
function choiceLabels(field,value) {
 const label = id=>field.options.find(option=>option.id===id)?.label
 return Array.isArray(value)?value.map(label):value===null?null:label(value)
}
const recordPath = map=>`/api/v1/apps/${map.appId}/entities/${map.entityId}/records/${map.recordId}`

export async function reconcileJuniper(truth, owner, receipt) {
 const job = receipt.job
 const mapping = await owner.send(`/api/v1/records/base-import/jobs/${job.id}/source-record-map.json`)
 assert.equal(mapping.status(),200)
 const {records} = await mapping.json()
 const bySource = new Map(records.map(row=>[row.sourceRecordId,row]))
 assert.equal(bySource.size,222)
 const totals = []
 let refsIn=0,refsCarried=0,sourceFields=0,nativeFields=0
 for(const table of truth.tables){
  const tableMap = bySource.get(table.records[0].id)
  const path = `/api/v1/apps/${job.appId}/entities/${tableMap.entityId}`
  const schema = await owner.call(path)
  const native = await owner.call(path+'/query',{limit:200})
  sourceFields += table.fields.length
  nativeFields += schema.fields.length + (schema.incomingRelations?.length??0)
  assert.deepEqual(new Set(native.items.map(row=>row.id)),new Set(table.records.map(row=>bySource.get(row.id).recordId)),table.name)
  const reported = receipt.tables.find(item=>item.tableKey===table.id)
  assert.deepEqual([reported.rowsRead,reported.created,reported.rejected],[table.records.length,native.items.length,0])
  totals.push([table.name,table.records.length,native.items.length,reported.rejected])
  for(const field of table.fields.filter(field=>field.type==='multipleRecordLinks')){
   const inputLinks = table.records.reduce((sum,row)=>sum+(sourceValue(row,field)?.length??0),0)
   const nativeField = schema.fields.find(item=>item.label===field.name)
   if(nativeField)for(const row of native.items){
    const value = row.fields[nativeField.id].value
    refsCarried += Array.isArray(value)?value.length:Number(Boolean(value))
   }else{
    // A reciprocal field has no second join set. The inverse counts are the
    // same checked edges in the forward table, read from the actual product.
    const inverse = schema.incomingRelations.find(item=>item.label===field.name)
    const forward = await owner.call(`/api/v1/apps/${job.appId}/entities/${inverse.sourceEntityId}/query`,{limit:200})
    for(const row of forward.items){
     const value = row.fields[inverse.sourceFieldId].value
     refsCarried += Array.isArray(value)?value.length:Number(Boolean(value))
    }
   }
   refsIn+=inputLinks
  }
 }
 assert.deepEqual([refsIn,refsCarried,receipt.airtable.linkDifferences.length],[639,638,1])
 assert.equal(receipt.airtable.linkDifferences[0].sourceTargetId,'rec00000000099999')
 assert.deepEqual(receipt.airtable.losses.filter(loss=>loss.kind==='attachment').map(loss=>loss.id).sort(),
  truth.tables[2].records.flatMap(row=>row.fields.Files??[]).map(file=>file.id).sort())
 assert.deepEqual([sourceFields,nativeFields],[22,21])
 return {bySource,totals,fields:[sourceFields,nativeFields,sourceFields-nativeFields],refs:[refsIn,refsCarried,receipt.airtable.linkDifferences.length]}
}

export async function sampleJuniper(truth, bySource, owner, customer, pages=[]) {
 // Include all three tables, both clock-change instants and an archived
 // order from the second page. Compare through each role's own record route.
 const selections = [[0,0],[1,0],[2,0],[2,1],[2,101]]
 const samples=[]
 for(const [tableIndex,rowIndex] of selections){
  const table=truth.tables[tableIndex], source=table.records[rowIndex], map=bySource.get(source.id)
  const path=recordPath(map)
  const schema=await owner.call(path.split('/records/')[0])
  const expectedTitle=sourceValue(source,table.fields[0])
  for(const [client,isOwner] of [[owner,true],[customer,false]]){
   const detail=await client.call(path)
   assert.equal(detail.record.createdAt,source.createdTime)
   if(source.fields['Last touched'])assert.equal(detail.record.updatedAt,source.fields['Last touched'])
   assert.equal(detail.record.allowedActions.some(action=>action.action==='record.patch'&&action.enabled),isOwner)
   for(const field of table.fields){
    const native=schema.fields.find(item=>item.label===field.name)
    const where=`${table.name}/${source.id}/${field.id}`
    const input=sourceValue(source,field)
    if(field.type==='multipleAttachments'){assert.equal(native,undefined,where);continue}
    if(field.type==='multipleRecordLinks'){
     const expected=(input??[]).map(id=>bySource.get(id)?.recordId).filter(Boolean)
     if(native){
      const value=detail.record.fields[native.id].value
      assert.deepEqual((Array.isArray(value)?value:value?[value]:[]).map(ref=>ref.recordId),expected,where)
     }else{
      const inverse=detail.incomingRelations.find(item=>item.label===field.name)
      assert.deepEqual(new Set(inverse.page.items.map(row=>row.id)),new Set(expected),where)
     }
     continue
    }
    const cell=detail.record.fields[native.id]
    assert.equal(cell.state,'value',where)
    if(['singleSelect','multipleSelects'].includes(field.type))
     assert.deepEqual(choiceLabels(native,cell.value),input??[],where)
    else if(field.type==='singleCollaborator')assert.deepEqual(JSON.parse(cell.value),input,where)
    else assert.equal(cell.value,field.type==='number'?String(input):field.type==='checkbox'?input??false:input,where)
   }
  }
  const display = []
  for(const [i,page] of pages.entries()){
   const url=`/app/records/${map.appId}/${map.entityId}/${map.recordId}`
   const response=await page.goto(url)
   assert.equal(response.status(),200)
   await expect(page.getByRole('heading',{name:expectedTitle,exact:true})).toBeVisible({timeout:30000})
   const edit=page.getByRole('button',{name:'Edit record',exact:true})
   await (i===0?expect(edit).toBeEnabled():expect(edit).toBeDisabled())
   for(const field of schema.fields.filter(item=>item.type==='relation')){
    const original=table.fields.find(item=>item.name===field.label),targets=(sourceValue(source,original)??[]).map(id=>bySource.get(id)).filter(Boolean)
    for(const target of targets)await expect(page.locator(`.cr-record-side a[href="/app/records/${target.appId}/${target.entityId}/${target.recordId}"]`).first()).toBeVisible({timeout:30000})
   }
   display.push(await page.locator('.cr-record-fields .cr-field').evaluateAll(rows=>rows.map(row=>[
    row.querySelector('dt').textContent,row.querySelector('dd').textContent,
   ])))
  }
  if(display.length===2)assert.deepEqual(display[0],display[1],source.id)
  samples.push(source.id)
 }
 return samples
}
