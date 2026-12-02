import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {newField} from '../../src/ui/records/schema/templates.ts'
import {manualSchemaHttp} from '../../src/domains/records/manual/http.server.ts'
import {createRecordHttp} from '../../src/domains/records/routes.server.ts'
import {createRecordRest} from '../../src/domains/records/rest/service.server.ts'
import {recordsCsvHttp} from '../../src/domains/records/csv-http.server.ts'
import {createBaseExport} from '../../src/domains/records/base-transfer/export-json.server.ts'
import {baseExportHttp} from '../../src/domains/records/base-transfer/export-http.server.ts'
import {prepareJsonSource,allocateJsonIdentities} from '../../src/domains/records/base-transfer/source-json.ts'
import {jsonIdentityMap} from '../../src/domains/records/base-transfer/json-remap.ts'
import {previewJsonImport} from '../../src/domains/records/base-transfer/plan-json.ts'
import {encodeCsv,parseCsv} from '../../src/domains/portability/csv.ts'
import {add} from './records-manual-harness.mjs'
import {assertPortableJsonSchema} from './json-schema-assert.mjs'
import {applyPreview} from './base-exit-runtime.mjs'

export async function formulaFormatJourney(h) {
 const origin='https://formula-formats.example.test', auth=async()=>h.ctx
 async function call(http,path,input,status=200) {
  const response=await http.fetch(new Request(origin+path,{
   method:input===undefined?'GET':'POST',headers:{origin,'content-type':'application/json'},
   ...(input===undefined?{}:{body:JSON.stringify(input)}),
  }))
  const body=await response.json()
  assert.equal(response.status,status,JSON.stringify(body))
  return status===200?body.data:body.error
 }
 const appId=createUlid(), entityId=createUlid(), shipmentsId=createUlid()
 const name=newField('Name'), amount=newField('Amount','number'), timestamp=newField('Delivery time','instant'), day=newField('Due','date')
 const earliest=newField('Earliest accepted year','date'), rawEarliest='0000-01-02'
 const shipment=newField('Shipment')
 const order={...newField('Order','relation'),relation:{ownerAppId:appId,entityId,cardinality:'one',onDelete:'restrict'}}
 const rawInstant='2026-10-17T19:05:00.000Z', rawDay='2026-10-17'
 const cases=[
  ['Price','{Amount}','number',{kind:'currency',places:2},'1234.5','$1,234.50'],
  ['Gold','{Amount}','number',{kind:'currency',places:1,currency:'XAU'},'1234.5','XAU 1,234.5'],
  ['Share','0.125','number',{kind:'percent',places:1},'0.125','12.5%'],
  ['Exact','9007199254740993.125','number',{kind:'decimal',places:3,grouping:false},'9007199254740993.125','9007199254740993.125'],
  ['Duration','3665.25','number',{kind:'duration',style:'tenths'},'3665.25','1:01:05.2'],
  ['Whole minutes','3665.25','number',{kind:'duration',style:'minutes'},'3665.25','1:01'],
  ['Whole seconds','-3665.25','number',{kind:'duration',style:'seconds'},'-3665.25','-1:01:05'],
  ['Eastern','{Delivery time}','instant',{kind:'date',style:'us',clock:'12',timeZone:'America/New_York'},rawInstant,'10/17/2026 3:05 PM'],
  ['Workspace clock','{Delivery time}','instant',{kind:'date',style:'iso',clock:'24',timeZone:'viewer'},rawInstant,'2026-10-18 05:05'],
  ['Friendly','{Due}','date',{kind:'date',style:'friendly'},rawDay,'October 17, 2026'],
  ['European','{Due}','date',{kind:'date',style:'european'},rawDay,'17/10/2026'],
  ['Calendar year zero','{Earliest accepted year}','date',{kind:'date',style:'iso'},rawEarliest,rawEarliest],
  ['Empty','IF(FALSE(), 1, BLANK())','number',{kind:'decimal',places:2,grouping:true},null,null],
 ]
 const fields=cases.map(([label,,resultType])=>({...newField(label,'computed'),readOnly:true,resultType}))
 const formulaSources=Object.fromEntries(fields.map((field,index)=>[field.id,cases[index][1]]))
 const draft={appId,name:'Formatted calculations',tables:[
  {id:entityId,label:'Orders',primaryFieldId:fields[0].id,fields:[name,amount,timestamp,day,earliest,...fields]},
  {id:shipmentsId,label:'Shipments',primaryFieldId:shipment.id,fields:[shipment,order]},
 ],formulaSources}
 const time=Date.parse(h.ctx.now)
 await h.db.prepare("INSERT INTO workspace(id,created_at,updated_at,name,timezone,currency) VALUES('workspace',?,?,'Formatting test','Australia/Brisbane','AUD')").bind(time,time).run()
 let r=(await h.create(draft)).r
 const row=await add(h,r,r.registry.get(appId,entityId).schema,{
  [name.id]:'Order 1',[amount.id]:'1234.5',[timestamp.id]:rawInstant,[day.id]:rawDay,[earliest.id]:rawEarliest,
 })
 await add(h,r,r.registry.get(appId,shipmentsId).schema,{[shipment.id]:'Shipment 1',[order.id]:row.ref})
 const rest=()=>createRecordHttp({...r.services,authenticate:auth,rest:createRecordRest(h.db,r.services,r.admission)})
 const entityPath=`/api/v1/apps/${appId}/rest/entities/${entityId}`
 const recordPath=entityPath+'/records/'+row.id
 const before=await call(rest(),recordPath)

 const edit=await r.manual.read(h.ctx,appId)
 for (const [index,field] of fields.entries()) edit.tables[0].fields.find(item=>item.id===field.id).formulaFormat=cases[index][3]
 const manual=manualSchemaHttp(r.manual,{},auth)
 for (const [label,format] of [
  ['Price',{kind:'currency',places:2,currency:'ZZZ'}],
  ['Price',{kind:'decimal',places:33,grouping:true}],
  ['Price',{kind:'date',style:'iso'}],
  ['Eastern',{kind:'date',style:'iso',timeZone:'Invalid/Zone'}],
  ['Due',{kind:'date',style:'iso'}],
 ]) {
  const invalid=structuredClone(edit)
  invalid.tables[0].fields.find(field=>field.label===label).formulaFormat=format
  await call(manual,'/api/v1/records/schema-preview',invalid,400)
 }
 const preview=await call(manual,'/api/v1/records/schema-preview',edit)
 assert.equal(preview.requiresOwnerReview,false)
 assert.ok(preview.impacts[0].changes.includes('Change result format for Price'))
 assert.deepEqual(preview.calculations[0].samples[0].before,preview.calculations[0].samples[0].after)
 await call(manual,'/api/v1/commands/release.adopt',{commandId:createUlid(),expected:[],input:{kind:'manual_schema',previewId:preview.id}})
 r=await h.runtime()

 const after=await call(rest(),recordPath)
 assert.deepEqual(after.fields,before.fields)
 assert.equal(after.version,before.version)
 const formatted=await call(rest(),recordPath+'?cellFormat=string')
 const page=await call(rest(),entityPath+'/query?cellFormat=string',{limit:1})
 assert.deepEqual(page.items[0].fields,formatted.fields)
 await call(rest(),recordPath+'?cellFormat=xml',undefined,400)
 for (const [index,field] of fields.entries()) {
  assert.deepEqual(after.fields[field.id],{state:'value',value:cases[index][4]})
  assert.deepEqual(formatted.fields[field.id],{state:'value',value:cases[index][5]})
 }
 assert.deepEqual(formatted.fields[amount.id],after.fields[amount.id])
 const csvHttp=recordsCsvHttp(r.csv,auth), csvPath='/api/v1/records/export-csv'
 const csvInput={appId,entityId,query:{fields:fields.map(field=>field.id)}}
 const csv=await call(csvHttp,csvPath,csvInput)
 const downloaded=await csvHttp.fetch(new Request(origin+csvPath,{
  method:'POST',headers:{origin,'content-type':'application/json',accept:'text/csv'},body:JSON.stringify(csvInput),
 }))
 assert.equal(downloaded.status,200)
 assert.equal(await downloaded.text(),csv.csv)
 assert.deepEqual(parseCsv(new TextEncoder().encode(csv.csv)).rows,[cases.map(testCase=>testCase[5]??'')])

 const shipmentInput={appId,entityId:shipmentsId,query:{fields:[shipment.id,order.id]}}
 const linkedCsv=await call(csvHttp,csvPath,shipmentInput)
 assert.equal(linkedCsv.csv,encodeCsv(['Shipment','Order'],[['Shipment 1','$1,234.50']]))
 const linkedDownload=await csvHttp.fetch(new Request(origin+csvPath,{
  method:'POST',headers:{origin,'content-type':'application/json',accept:'text/csv'},body:JSON.stringify(shipmentInput),
 }))
 assert.equal(linkedDownload.status,200)
 assert.equal(await linkedDownload.text(),linkedCsv.csv)
 for (const contents of [linkedCsv.csv, encodeCsv(['Shipment','Order'],[['Shipment 1','1234.5']])]) {
  const plan=await call(csvHttp,'/api/v1/records/import-preview',{
   appId,entityId:shipmentsId,csv:contents,mapping:[{column:'Shipment',fieldId:shipment.id},{column:'Order',fieldId:order.id}],mergeFieldId:shipment.id,
  })
  assert.equal(plan.rejected,0,JSON.stringify(plan.errors))
  assert.equal(plan.unchanged,1)
 }

 const exported=await call(baseExportHttp(createBaseExport(h.db,r.services),auth),'/api/v1/records/base-export',{appId,format:'json'})
 const snapshot=JSON.parse(exported.content), table=snapshot.base.tables[0]
 assert.equal(table.primaryFieldId,fields[0].id)
 assertPortableJsonSchema(snapshot)
 for (const [index,field] of fields.entries()) {
  assert.deepEqual(table.fields.find(item=>item.id===field.id).formulaFormat,cases[index][3])
  assert.deepEqual(table.records[0].values[field.id],cases[index][4])
 }
 const source=prepareJsonSource({filename:'formatted.cradle.json',bytes:new TextEncoder().encode(exported.content)})
 const ids=allocateJsonIdentities(snapshot,'copy'), map=jsonIdentityMap(snapshot,ids)
 const copy=await applyPreview(h,previewJsonImport(source,{name:'Copied formats'},ids))
 r=copy.r
 const copiedPath=`/api/v1/apps/${ids.appId}/rest/entities/${map.get(entityId)}`
 const [copiedRaw,copiedDisplay]=await Promise.all([
  call(rest(),copiedPath+'/query',{}),
  call(rest(),copiedPath+'/query?cellFormat=string',{}),
 ])
 assert.equal((await call(rest(),copiedPath)).primaryFieldId,map.get(fields[0].id))
 for (const [index,field] of fields.entries()) {
  assert.deepEqual(copiedRaw.items[0].fields[map.get(field.id)],{state:'value',value:cases[index][4]})
  assert.deepEqual(copiedDisplay.items[0].fields[map.get(field.id)],{state:'value',value:cases[index][5]})
 }
 const copiedCsv=await call(recordsCsvHttp(r.csv,auth),csvPath,{
  appId:ids.appId,entityId:map.get(shipmentsId),query:{fields:[map.get(shipment.id),map.get(order.id)]},
 })
 assert.equal(copiedCsv.csv,linkedCsv.csv)

 const second=await add(h,r,r.registry.get(appId,entityId).schema,{
  [name.id]:'Order 2',[amount.id]:'1234.501',[timestamp.id]:rawInstant,[day.id]:rawDay,[earliest.id]:rawEarliest,
 })
 assert.notEqual(second.id,row.id)
 const ambiguous=await call(recordsCsvHttp(r.csv,auth),'/api/v1/records/import-preview',{
  appId,entityId:shipmentsId,csv:linkedCsv.csv,mapping:[{column:'Shipment',fieldId:shipment.id},{column:'Order',fieldId:order.id}],mergeFieldId:shipment.id,
 })
 assert.equal(ambiguous.rejected,1)
 assert.match(ambiguous.errors[0].message,/matches several linked records/)

 const policy=await h.db.prepare('SELECT id,rules_json FROM authority_policies WHERE app_id=?').bind(appId).first()
 const rules=JSON.parse(policy.rules_json)
 for (const rule of rules) if (rule.entityId===entityId) {
  rule.readableFields=rule.readableFields.filter(id=>id!==amount.id)
 }
 await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules),policy.id).run()
 r=await h.runtime()
 const restricted=await call(rest(),recordPath+'?cellFormat=string')
 assert.ok(!Object.hasOwn(restricted.fields,amount.id))
 assert.equal(restricted.fields[fields[0].id].state,'redacted')
 assert.equal(restricted.fields[fields[2].id].value,'12.5%')
 const exportError=await call(recordsCsvHttp(r.csv,auth),csvPath,shipmentInput,403)
 assert.match(exportError.message,/restricted|unavailable/)
}
