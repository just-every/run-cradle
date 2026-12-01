import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createUlid} from '../src/core/shared/ids.ts'
import {createCommandHttp} from '../src/core/registry/http.ts'
import {createRecordHttp} from '../src/domains/records/routes.server.ts'
import {recordsCsvHttp} from '../src/domains/records/csv-http.server.ts'
import {newField} from '../src/ui/records/schema/templates.ts'
import {add,harness} from './helpers/records-manual-harness.mjs'

const action = '/api/v1/commands/record.create-linked'
const schemaEntity = '00000000000000000000000001'

test('[FIELD-005] Linked creation commits both rows and their audit together under current order and vendor policy', async () => {
 const h = await harness()
 try {
  const appId = createUlid(), ordersId = createUlid(), vendorsId = createUlid()
  const name = {...newField('Vendor name'), required:true}, city = newField('City'), order = newField('Order name')
  const relation = {ownerAppId:appId, entityId:vendorsId, cardinality:'one', onDelete:'restrict'}
  const vendor = {...newField('Vendor','relation'), relation}
  const vendors = {...newField('Other vendors','relation'), relation:{...relation,cardinality:'many'}}
  const disabled = {...newField('Backup vendor','relation'), relation, linkPicker:{searchFieldIds:[],displayFieldIds:[],allowCreate:false}}
  const {r} = await h.create({appId,name:'Purchasing',tables:[
   {id:vendorsId,label:'Vendors',fields:[name,city]}, {id:ordersId,label:'Orders',fields:[order,vendor,vendors,disabled]},
  ]})
  const vendorSchema = r.registry.get(appId,vendorsId).schema, orderSchema = r.registry.get(appId,ordersId).schema
  const priorVendor = await add(h,r,vendorSchema,{[name.id]:'Previously linked vendor'})
  const source = await add(h,r,orderSchema,{[order.id]:'Order 42',[vendors.id]:[priorVendor.ref]})
  const stale = await add(h,r,orderSchema,{[order.id]:'Order 43'})
  const origin = 'https://picker.example.test', authenticate = async () => h.ctx
  const commands = createCommandHttp({...r,authenticate})
  const reads = createRecordHttp({...r.services,authenticate})
  const csv = recordsCsvHttp(r.csv,authenticate)
  async function call(http,path,input,status=200) {
   const response = await http.fetch(new Request(origin+path,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(input)}))
   const body = await response.json()
   assert.equal(response.status,status,JSON.stringify(body))
   return body.data ?? body.error
  }
  const rows = entityId => call(reads,`/api/v1/apps/${appId}/entities/${entityId}/query`,{})
  const candidates = fieldId => call(csv,'/api/v1/records/link-candidates',{appId,entityId:ordersId,fieldId,recordId:source.id})
  const command = (record, label, fieldId = vendor.id) => ({
   commandId:createUlid(), expected:[{ref:record.ref,version:record.version}, {ref:{appId,entityId:schemaEntity,recordId:vendorsId},version:vendorSchema.version}],
   input:{ref:record.ref,fieldId,values:{[name.id]:label,[city.id]:'Austin'},changes:{[order.id]:'Order revised'}},
  })
  const audit = async id => (await h.db.prepare('SELECT action,subject_json,changes_json FROM admission_audit WHERE command_id=? ORDER BY action').bind(id).all()).results
  assert.deepEqual((await candidates(vendor.id)).createFieldIds,[name.id,city.id])
  assert.equal((await candidates(disabled.id)).createFieldIds,undefined)
  const disabledAttempt = command(source,'Disabled vendor',disabled.id)
  await call(commands,action,disabledAttempt,403)
  const wrongBase = command(source,'Vendor using another base revision')
  wrongBase.expected[1].ref.appId = createUlid()
  assert.equal((await call(commands,action,wrongBase,409)).code,'schema_conflict')

  const accepted = command(source,'New vendor')
  const receipt = await call(commands,action,accepted)
  const updated = receipt.value, vendorRef = updated.fields[vendor.id].value
  assert.equal(updated.version,source.version+1)
  assert.equal(updated.fields[order.id].value,'Order revised')
  assert.deepEqual((await rows(ordersId)).items.find(row=>row.id===source.id).fields[vendor.id].value,vendorRef)
  assert.equal((await rows(vendorsId)).items.find(row=>row.id===vendorRef.recordId).fields[city.id].value,'Austin')
  const facts = await audit(accepted.commandId)
  assert.deepEqual(facts.map(fact=>[fact.action,JSON.parse(fact.subject_json)]),[['record.create',vendorRef],['record.patch',source.ref]])
  assert.deepEqual(JSON.parse(facts[1].changes_json).find(change=>change.fieldId===vendor.id).after.value,vendorRef)
  assert.deepEqual(await call(commands,action,accepted),receipt,'Replaying the command preserves the same two audited writes')
  assert.equal((await audit(accepted.commandId)).length,2)

  // Change the order between preparation and the final D1 batch.
  const racing = command(stale,'Vendor from stale order')
  const wrapped = await h.runtime(admission=>({...admission,async commit(ctx,plan){
   await r.commands.get('record.patch').execute(ctx,{commandId:createUlid(),expected:[{ref:stale.ref,version:stale.version}],input:{ref:stale.ref,changes:{[order.id]:'Concurrent edit'}}})
   return admission.commit(ctx,plan)
  }}))
  assert.equal((await call(createCommandHttp({...wrapped,authenticate}),action,racing,409)).code,'version_conflict')

  // Force the guarded order update to miss after the vendor insert has executed.
  const target = r.registry.get(appId,vendorsId), sourceTable = r.registry.get(appId,ordersId).table.tableId
  const lateFailure = command(updated,'Vendor inserted before a failed link')
  h.sql.exec(`CREATE TRIGGER fail_picked_vendor_link AFTER INSERT ON "${target.table.tableId}"
   WHEN NEW."${target.fields.get(name.id).column}"='Vendor inserted before a failed link'
   BEGIN UPDATE "${sourceTable}" SET version=version+1 WHERE id='${source.id}'; END;`)
  try {
   assert.equal((await call(commands,action,lateFailure,409)).code,'version_conflict')
  } finally { h.sql.exec('DROP TRIGGER fail_picked_vendor_link') }

  const policy = await h.db.prepare('SELECT id,rules_json FROM authority_policies WHERE app_id=?').bind(appId).first()
  const rules = JSON.parse(policy.rules_json)
  const setRules = next => h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(next),policy.id).run()
  const deniedCreate = rules.map(rule=>rule.entityId===vendorsId ? {...rule,actions:rule.actions.filter(item=>item!=='record.create')} : rule)
  const revocationRace = command(updated,'Vendor from a revoked create permit')
  const revoked = await h.runtime(admission=>({...admission,async commit(ctx,plan){
   await setRules(deniedCreate)
   return admission.commit(ctx,plan)
  }}))
  assert.equal((await call(createCommandHttp({...revoked,authenticate}),action,revocationRace,409)).code,'version_conflict')
  assert.equal((await candidates(vendor.id)).createFieldIds,undefined)
  const deniedVendor = command(updated,'Denied vendor')
  await call(commands,action,deniedVendor,403)
  await setRules(rules.map(rule=>rule.entityId===ordersId ? {...rule,writableFields:rule.writableFields.filter(id=>id!==vendor.id)} : rule))
  assert.equal((await candidates(vendor.id)).createFieldIds,undefined)
  const deniedOrder = command(updated,'Vendor for forbidden order field')
  await call(commands,action,deniedOrder,403)
  await setRules(rules)

  for (const attempt of [racing,lateFailure,revocationRace,deniedVendor,deniedOrder,disabledAttempt,wrongBase]) assert.deepEqual(await audit(attempt.commandId),[])
  assert.deepEqual((await rows(vendorsId)).items.map(row=>row.fields[name.id].value).sort(),['New vendor','Previously linked vendor'])
  const orders = (await rows(ordersId)).items
  assert.equal(orders.find(row=>row.id===stale.id).fields[vendor.id].value,null)
  assert.equal(orders.find(row=>row.id===source.id).version,updated.version)
  assert.deepEqual(orders.find(row=>row.id===source.id).fields[vendor.id].value,vendorRef)

  // A multi-link appends even when an existing target becomes hidden by row policy.
  await setRules(rules.map(rule=>rule.entityId===vendorsId ? {...rule,rows:{kind:'condition',fieldId:name.id,op:'ne',value:'Previously linked vendor'}} : rule))
  assert.deepEqual((await candidates(vendors.id)).createFieldIds,[name.id,city.id])
  const appended = (await call(commands,action,command(updated,'Another vendor',vendors.id))).value
  const newRef = appended.fields[vendors.id].value[0]
  assert.equal(appended.fields[vendors.id].value.length,1)
  await setRules(rules)
  assert.deepEqual((await rows(ordersId)).items.find(row=>row.id===source.id).fields[vendors.id].value,[priorVendor.ref,newRef])
 } finally { h.close() }
})
