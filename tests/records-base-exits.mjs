import {baseStreamExits} from './helpers/base-stream-exits.mjs'
import {storeReferenceReturns} from './helpers/store-reference-exits.mjs'
import {userAutomationRuntime} from './helpers/user-automation-runtime.mjs'
import {assertExitSource} from './helpers/base-exit-source-oracle.mjs'
import {attachCorrespondence} from '../src/domains/records/base-transfer/correspondence.ts'
import {assertCorrespondenceSchema,assertPortableJsonSchema} from './helpers/json-schema-assert.mjs'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {contract} from './contract.mjs'
import {harness,add} from './helpers/records-manual-harness.mjs'
import {openImportD1} from './helpers/records-import-d1-runtime.mjs'
import {prepareFixture} from './helpers/records-import-fixture.mjs'
import {applyPreview,addMetadata,nativeSqlSnapshot} from './helpers/base-exit-runtime.mjs'
import {createUlid} from '../src/core/shared/ids.ts'
import {templateBase,newField} from '../src/ui/records/schema/templates.ts'
import {launchExitDraft} from './helpers/base-exit-launch-draft.mjs'
import {createBaseExport} from '../src/domains/records/base-transfer/export-json.server.ts'
import {canonicalBaseSnapshot} from '../src/domains/records/base-transfer/json-format.ts'
import {prepareJsonSource} from '../src/domains/records/base-transfer/source-json.ts'
import {createJsonIdentityPreflight} from '../src/domains/records/base-transfer/json-identities.server.ts'
import {previewJsonImport} from '../src/domains/records/base-transfer/plan-json.ts'
import {jsonIdentityMap} from '../src/domains/records/base-transfer/json-remap.ts'
import {prepareCsvSource,allocateImportIdentities} from '../src/domains/records/base-transfer/source.ts'
import {previewBaseImport} from '../src/domains/records/base-transfer/plan.ts'
import {exportCsvSet} from '../src/domains/records/base-transfer/export-csv-set.ts'
import {RECORD_SCHEMA_ENTITY_ID} from '../src/domains/records/contracts.ts'
const bytes=value=>new TextEncoder().encode(JSON.stringify(value)),reverse=map=>new Map([...map].map(([a,b])=>[b,a]))
async function open(){const directory=await mkdtemp(join(tmpdir(),'base-exit-')),storage=await openImportD1(directory,true),h=await harness({...storage,close:()=>{}});return {h,async close(){await storage.close();await rm(directory,{recursive:true,force:true})}}}
async function seed(h,key){let appId,r;if(key.startsWith('fixture:')||key.startsWith('api:')){const fixture=await prepareFixture(key.slice(key.indexOf(':')+1),key.startsWith('api:')?'api':'csv'),applied=await applyPreview(h,fixture.preview);appId=fixture.preview.identities.appId;r=applied.r;await assertExitSource(h,r,fixture,key.startsWith('api:')?'api':'csv',(await applied.service.status(h.ctx,applied.job.id)).report)}else{const draft=key==='launch'?launchExitDraft():templateBase(key);for(const table of draft.tables){table.primaryFieldId=table.fields[0].id;table.incomingRelations=[]}const created=await h.create(draft);appId=draft.appId;r=created.r;const refs=new Map();for(const table of draft.tables){const schema=r.registry.get(appId,table.id).schema,rows=[];for(let index=0;index<3;index++){const values={};for(const field of schema.fields){if(field.type==='computed')continue;if(field.type==='relation')values[field.id]=refs.get(field.relation.entityId)?.[index%3]??null;else if(field.type==='text')values[field.id]=`${field.label} ${index}, "北"`;else if(field.type==='url')values[field.id]=`https://business.example/${index}`;else if(field.type==='number')values[field.id]=index===2?null:String(index+1)+'.125';else if(field.type==='date')values[field.id]=index===2?null:`2026-10-0${index+1}`;else if(field.type==='boolean')values[field.id]=index===0;else if(field.type==='select')values[field.id]=field.options[index%field.options.length].id}rows.push((await add(h,r,schema,values)).ref)}refs.set(table.id,rows)}}
 // Every case has unused choices plus saved grid/board/form metadata.
 let edit=await r.manual.read(h.ctx,appId),select=edit.tables.flatMap(t=>t.fields).find(f=>f.type==='select');if(!select){select=newField('Portable status','select');select.options=[{id:createUlid(),label:'Active'},{id:createUlid(),label:'Unused portable option'}];edit.tables[0].fields.push(select)}else{select.options.push({id:createUlid(),label:'Unused portable option'});for(const table of edit.tables)for(const field of table.fields)if(field.type==='computed'&&field.resultType==='select'&&field.expression.valueFieldId===select.id)field.options=select.options}
 // Existing native options cannot be mutated by schema adoption: add a distinct
 // optional select field to carry a deliberately unused option in every case.
 if(r.registry.list(appId).some(d=>d.schema.fields.some(f=>f.id===select.id))){edit=await r.manual.read(h.ctx,appId);const extra=newField('Portable unused choices','select');extra.options=[{id:createUlid(),label:'Active'},{id:createUlid(),label:'Unused portable option'}];edit.tables[0].fields.push(extra)}
 const impact=await r.manual.preview(h.ctx,edit);await r.manual.adopt(h.ctx,createUlid(),impact.id);r=await h.runtime();await addMetadata(h,r,appId);return {r,appId}
}
function csvMap(original,set,preview){const map=new Map([[original.base.id,preview.identities.appId]]);for(const [index,table]of original.base.tables.entries()){const filename=set.files[index].filename,identity=preview.identities.tables[filename],ordered=[table.fields.find(f=>f.id===table.primaryFieldId),...table.fields.filter(f=>f.id!==table.primaryFieldId)];map.set(table.id,identity.entityId);for(const [n,field]of ordered.entries()){map.set(field.id,identity.fields[`column-${n+1}`]);if(field.type==='select')for(const option of field.options)map.set(option.id,identity.options[`column-${n+1}`][option.label])}for(const [n,incoming]of table.incomingRelations.entries())map.set(incoming.id,identity.fields[`column-${ordered.length+n+1}`]);for(const [n,row]of table.records.entries())map.set(row.id,identity.records[`row-${n+1}`])}return map}
contract('RECORDS-005 RECORDS-006',"actual D1 portable base return matrix preserves native data, reviewed correspondence and independent JSON copies",async()=>{
 for(const key of ['fixture:crm-example','fixture:project-tracker','fixture:edges','api:crm-example','api:project-tracker','api:edges','crm','projects','launch']){
  try{await (async()=>{
 if(key==='launch'){const worker=await userAutomationRuntime(0);try{await storeReferenceReturns(worker)}finally{await worker.close()}}
 let source=await open(),snapshot,native,csv
 try{const {h}=source,{r,appId}=await seed(h,key);native=await nativeSqlSnapshot(h,r,appId);snapshot=await createBaseExport(h.db,r.services)(h.ctx,appId);assertPortableJsonSchema(snapshot);if(key.startsWith('fixture:'))await baseStreamExits(h,r,snapshot);assert.ok(snapshot.base.views.some(v=>v.display==='grid'));assert.ok(snapshot.base.views.some(v=>v.display==='board'));assert.ok(snapshot.base.forms.length);assert.ok(snapshot.base.tables.some(t=>t.fields.some(f=>f.options?.some(o=>o.label==='Unused portable option'))));assert.equal(snapshot.base.tables.reduce((n,t)=>n+t.records.length,0),native.tables.reduce((n,t)=>n+t.records.length,0));const jsonSource=prepareJsonSource({filename:'base.cradle.json',bytes:bytes(snapshot)}),ids=await createJsonIdentityPreflight(h.db,r.registry).allocate(jsonSource),map=jsonIdentityMap(snapshot,ids);for(const [a,b]of map)assert.notEqual(a,b);const copied=await applyPreview(h,previewJsonImport(jsonSource,{name:snapshot.base.name},ids));assert.deepEqual(await nativeSqlSnapshot(h,copied.r,ids.appId,reverse(map)),native);assert.deepEqual(await nativeSqlSnapshot(h,copied.r,appId),native);assert.equal((await copied.service.status(h.ctx,copied.job.id)).reconciliation.ok,true);csv=exportCsvSet(snapshot)}finally{await source.close()}
 let fresh=await open();try{const {h}=fresh,r=await h.runtime(),source=prepareJsonSource({filename:'base.cradle.json',bytes:bytes(snapshot)}),ids=await createJsonIdentityPreflight(h.db,r.registry).allocate(source);assert.equal(ids.appId,snapshot.base.id);const applied=await applyPreview(h,previewJsonImport(source,{name:snapshot.base.name},ids)),restored=await createBaseExport(h.db,applied.r.services)(h.ctx,ids.appId);assertPortableJsonSchema(restored);assert.equal(canonicalBaseSnapshot(restored),canonicalBaseSnapshot(snapshot));const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);const clean=value=>{const clone=structuredClone(value);delete clone.envelope.capturedAt;return clone};assert.equal(canonical(clean(restored)),canonical(clean(snapshot)));assert.deepEqual(await nativeSqlSnapshot(h,applied.r,ids.appId),native);let undone=await applied.service.undo(h.ctx,applied.job.id),n=0;while(undone.state==='undoing'&&n++<100)undone=await applied.service.resume(h.ctx,applied.job.id);assert.equal(undone.state,'undone');assert.equal((await applied.service.status(h.ctx,applied.job.id)).reconciliation.ok,true);assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM record_views WHERE app_id=?').bind(ids.appId).first()).n,0);assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM record_forms WHERE app_id=?').bind(ids.appId).first()).n,0);assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM record_schemas WHERE app_id=?').bind(ids.appId).first()).n,snapshot.base.tables.length);assert.equal((await applied.service.originals(h.ctx,applied.job.id))[0].original.base64,Buffer.from(bytes(snapshot)).toString('base64'))}finally{await fresh.close()}
 fresh=await open();try{const {h}=fresh,source=attachCorrespondence(prepareCsvSource(csv.files.map(file=>({filename:file.filename,bytes:new TextEncoder().encode(file.csv)}))),{filename:'correspondence.json',bytes:bytes(csv.correspondence)}),proposed=previewBaseImport(source,csv.options,allocateImportIdentities(source)),preview=previewBaseImport(source,{...csv.options,correspondenceAcceptedFingerprint:proposed.correspondenceReview.fingerprint},proposed.identities),map=csvMap(snapshot,csv,preview),applied=await applyPreview(h,preview),actual=await nativeSqlSnapshot(h,applied.r,preview.identities.appId,reverse(map));const expectedTables=native.tables;if(key==='api:edges'){const accounting=preview.report.tables.flatMap(t=>t.links).reduce((sum,l)=>({resolved:sum.resolved+l.resolved,ambiguous:sum.ambiguous+l.ambiguous,unresolved:sum.unresolved+l.unresolved}),{resolved:0,ambiguous:0,unresolved:0});assert.deepEqual(accounting,{resolved:8,ambiguous:1,unresolved:0});assert.equal(preview.acknowledgments.ambiguous,true);assert.equal(preview.links.reduce((n,l)=>n+l.targetRecordIds.length,0),9)}assert.deepEqual(actual.tables,expectedTables);for(const table of actual.tables){const expected=expectedTables.find(t=>t.schema.id===table.schema.id);assert.deepEqual(table.records,expected.records);assert.deepEqual(table.schema.fields.filter(f=>f.options).map(f=>f.options),expected.schema.fields.filter(f=>f.options).map(f=>f.options))}assert.deepEqual(actual.views,[]);assert.deepEqual(actual.forms,[]);assert.equal(native.views.length,2);assert.equal(native.forms.length,1);assert.equal(preview.report.tables.reduce((n,t)=>n+t.rejected,0),0);assert.equal(preview.report.tables.flatMap(t=>t.links).reduce((n,l)=>n+l.unresolved+l.ambiguous,0),key==='api:edges'?1:0)}finally{await fresh.close()}
})()}catch(error){throw new Error('RECORDS-005 RECORDS-006 '+key+': '+error.message,{cause:error})}
 }
})

contract('IFACE-004 RECORDS-006', 'Native JSON and accepted CSV correspondence restore configured record buttons', async () => {
 const source = await open(), fresh = await open()
 try {
  const {h} = source, title = {...newField('Order'), required:true}, status = newField('Status','multi_select')
  status.options = [{id:createUlid(),label:'Queued'},{id:createUlid(),label:'Approved'}]
  const button = {id:createUlid(),label:'Approve order',fieldId:status.id,value:[status.options[1].id],confirmation:false}
  const table = {id:createUlid(),label:'Orders',primaryFieldId:title.id,fields:[title,status],recordButtons:[button]}
  const appId = createUlid(), {r} = await h.create({appId,name:'Portable buttons',tables:[table]})
  await add(h,r,r.registry.get(appId,table.id).schema,{[title.id]:'Sample order',[status.id]:[status.options[0].id]})
  const snapshot = await createBaseExport(h.db,r.services)(h.ctx,appId)
  assertPortableJsonSchema(snapshot)
  assert.deepEqual(snapshot.base.tables[0].recordButtons,[button])
  await baseStreamExits(h,r,snapshot)

  const native = prepareJsonSource({filename:'base.cradle.json',bytes:bytes(snapshot)})
  const freshRuntime = await fresh.h.runtime()
  const freshIds = await createJsonIdentityPreflight(fresh.h.db,freshRuntime.registry).allocate(native)
  const returned = await applyPreview(fresh.h,previewJsonImport(native,{name:''},freshIds))
  const freshSnapshot = await createBaseExport(fresh.h.db,returned.r.services)(fresh.h.ctx,appId)
  assert.equal(canonicalBaseSnapshot(freshSnapshot),canonicalBaseSnapshot(snapshot))
  const copyIds = await createJsonIdentityPreflight(h.db,r.registry).allocate(native)
  const copyMap = jsonIdentityMap(snapshot,copyIds)
  const copy = await applyPreview(h,previewJsonImport(native,{name:''},copyIds))

  const csv = exportCsvSet(snapshot)
  assertCorrespondenceSchema(csv.correspondence)
  assert.ok(csv.warnings.some(warning=>warning.includes('Plain CSV omits this button column')))
  const uploaded = attachCorrespondence(prepareCsvSource(csv.files.map(file=>({filename:file.filename,bytes:new TextEncoder().encode(file.csv)}))),{filename:'correspondence.json',bytes:bytes(csv.correspondence)})
  const proposed = previewBaseImport(uploaded,csv.options,allocateImportIdentities(uploaded))
  assert.equal(proposed.schemaDraft.tables[0].recordButtons,undefined)
  assert.ok(proposed.report.diagnostics.some(diagnostic=>diagnostic.code==='BUTTON_NOT_CARRIED'))
  const accepted = previewBaseImport(uploaded,{...csv.options,correspondenceAcceptedFingerprint:proposed.correspondenceReview.fingerprint},proposed.identities)
  const csvIds = accepted.identities, jsonTable = copyIds.tables[table.id], csvTable = csvIds.tables[csv.files[0].filename]
  const csvCopy = await applyPreview(h,accepted)
  for (const {runtime,copyApp,entityId,copiedButtonId,fieldId,value} of [
   {runtime:copy.r,copyApp:copyIds.appId,entityId:jsonTable.entityId,copiedButtonId:copyMap.get(button.id),fieldId:copyMap.get(status.id),value:copyMap.get(button.value[0])},
   {runtime:csvCopy.r,copyApp:csvIds.appId,entityId:csvTable.entityId,copiedButtonId:csvIds.recordButtons[button.id],fieldId:csvTable.fields['column-2'],value:csvTable.options['column-2'].Approved},
  ]) {
   const schema = runtime.registry.get(copyApp,entityId).schema
   assert.notEqual(copiedButtonId,button.id)
   assert.deepEqual(schema.recordButtons,[{...button,id:copiedButtonId,fieldId,value:[value]}])
   const scope = await runtime.policy.scope(h.ctx,{appId:copyApp,entityId,purpose:'read'})
   const row = (await runtime.services.reader.query(h.ctx,scope,{limit:1})).items[0]
   assert.equal(row.recordButtons[0].enabled,true)
   const updated = await runtime.commands.get('record.button-run').execute(h.ctx,{
    commandId:createUlid(),expected:[{ref:row.ref,version:row.version},{ref:{appId:copyApp,entityId:RECORD_SCHEMA_ENTITY_ID,recordId:entityId},version:schema.version}],
    input:{ref:row.ref,buttonId:copiedButtonId,confirmed:false},
   })
   assert.deepEqual(updated.result.value.fields[fieldId],{state:'value',value:[value]})
  }
 } finally { await fresh.close(); await source.close() }
})
