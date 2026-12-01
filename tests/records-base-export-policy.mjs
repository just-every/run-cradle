import {userAutomationRuntime} from './helpers/user-automation-runtime.mjs'
import {csvDownloadEntries} from './helpers/base-csv-download.mjs'
import {assertPortableJsonSchema} from './helpers/json-schema-assert.mjs'
import {addMetadata} from './helpers/base-exit-runtime.mjs'
import assert from 'node:assert/strict'
import {contract} from './contract.mjs'
import {harness,add} from './helpers/records-manual-harness.mjs'
import {createUlid} from '../src/core/shared/ids.ts'
import {newField} from '../src/ui/records/schema/templates.ts'
import {createBaseExport} from '../src/domains/records/base-transfer/export-json.server.ts'
async function setup(empty=false){const h=await harness(),primary=newField('Name'),email=newField('Business email'),draft={appId:createUlid(),name:'Exportable business',tables:[{id:createUlid(),label:'People',primaryFieldId:primary.id,incomingRelations:[],fields:[primary,email]}]},created=await h.create(draft),table=created.r.registry.get(draft.appId,draft.tables[0].id).schema;if(!empty)await add(h,created.r,table,{[primary.id]:'Visible business',[email.id]:'customer@example.test'});return {h,r:created.r,draft,table,primary,email}}
contract('RECORDS-006','read-only purpose, denied fields and row restrictions refuse a complete base export',async()=>{for(const restriction of ['purpose','field','row']){const {h,draft,primary}=await setup();try{const row=await h.db.prepare('SELECT id,rules_json FROM authority_policies WHERE app_id=?').bind(draft.appId).first(),rules=JSON.parse(row.rules_json);for(const rule of rules)if(rule.entityId===draft.tables[0].id){if(restriction==='purpose')rule.purposes=['read'];if(restriction==='field')rule.readableFields=rule.readableFields.filter(id=>id!==primary.id);if(restriction==='row')rule.rows={kind:'condition',fieldId:primary.id,op:'eq',value:'Visible business'}}await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules),row.id).run();const r=await h.runtime();await assert.rejects(createBaseExport(h.db,r.services)(h.ctx,draft.appId),/export|access|scope|field|authority/i)}finally{h.close()}}})
contract('RECORDS-006','final export fence catches insertion into an initially empty table, deletion and session revocation',async()=>{for(const action of ['insert','delete','revoke']){const {h,r,draft}=await setup(action==='insert');try{const d=r.registry.get(draft.appId,draft.tables[0].id),prepare=h.db.prepare.bind(h.db);let injected=false;h.db.prepare=sql=>{const statement=prepare(sql);if(/^SELECT 1 WHERE/.test(sql)){const first=statement.first.bind(statement);statement.first=async(...args)=>{if(!injected){injected=true;if(action==='revoke')await prepare('UPDATE authority_sessions SET revoked_at=? WHERE id=?').bind(Date.now(),h.session).run();else if(action==='delete')await prepare(`DELETE FROM "${d.table.tableId}"`).run();else await prepare(`INSERT INTO "${d.table.tableId}"(id,version,created_at,updated_at,lifecycle,schema_version) VALUES(?,1,?,?,'active',1)`).bind(createUlid(),h.ctx.now,h.ctx.now).run()}return first(...args)}}return statement};await assert.rejects(createBaseExport(h.db,r.services)(h.ctx,draft.appId),/stale|changed/);assert.equal(injected,true)}finally{h.close()}}})
contract('RECORDS-006','private view owned by another operator fails closed instead of disappearing from a complete export',async()=>{const {h,r,draft,primary}=await setup();try{const view=(await r.services.metadata.prepareView(h.ctx,{appId:draft.appId,entityId:draft.tables[0].id,name:'Private view sentinel',display:'grid',fields:[primary.id],filter:{kind:'all',conditions:[]},sort:[],groupBy:[],layout:{titleFieldId:primary.id},visibility:'private',shipped:false})).value;await h.db.prepare('INSERT INTO record_views(id,app_id,entity_id,owner_id,version,visibility,definition_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(view.id,view.appId,view.entityId,createUlid(),view.version,view.visibility,JSON.stringify(view),view.createdAt,view.updatedAt).run();await assert.rejects(createBaseExport(h.db,r.services)(h.ctx,draft.appId),/View not found/)}finally{h.close()}})

contract('RECORDS-006', 'authenticated JSON and ZIP downloads retain business data without exposing private custody', async () => {
 const h = await userAutomationRuntime(0)
 try {
  const {record} = await h.create('Visible business')
  const businessEmail = 'customer@example.test'
  const patched = await h.patch(record, {[h.statusId]: businessEmail})
  assert.equal(patched.data.state, 'committed')

  const now = Date.now()
  await h.db.prepare('UPDATE operators SET email=? WHERE id=?').bind('CANARY-OPERATOR@example.test', h.operator).run()
  await h.db.prepare('INSERT INTO authority_sessions(id,principal_id,token_hash,csrf_hash,authentication_epoch,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,1,?,?,?)')
   .bind(createUlid(), h.operator, 'CANARY-SESSION', createUlid(), now, now, now + 3_600_000).run()
  await h.db.prepare('INSERT INTO authority_credentials(id,principal_id,token_hash,audience,scopes_json,created_at,expires_at) VALUES(?,?,?,?,?,?,?)')
   .bind(createUlid(), h.operator, 'CANARY-CREDENTIAL', 'test', '[]', now, now + 3_600_000).run()
  const digest = '0'.repeat(64)
  await h.db.prepare('INSERT INTO record_import_reviews(id,app_id,principal_id,fingerprint,physical_fingerprint,schema_fingerprint,schema_preview_id,detail_json,detail_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .bind(createUlid(), h.appId, h.operator, digest, digest, digest, createUlid(), 'CANARY-CUSTODY', digest, new Date(now).toISOString()).run()

  const appId = createUlid(), entityId = createUlid(), name = newField('Name')
  const preview = (await h.request('/api/v1/records/schema-preview', {
   method: 'POST', body: {appId, name: 'CANARY-OTHER-BASE', tables: [{id: entityId, label: 'Elsewhere', primaryFieldId: name.id, fields: [name]}]},
  })).data
  await h.request('/api/v1/commands/release.adopt', {
   method: 'POST', body: {commandId: createUlid(), expected: [], input: {kind: 'manual_schema', previewId: preview.id}},
  })
  const savedView = await h.request('/api/v1/commands/view.save', {
   method: 'POST',
   body: {commandId: createUlid(), expected: [], input: {view: {
    appId, entityId, name: 'CANARY-OTHER-VIEW', display: 'grid', fields: [name.id], filter: {kind: 'all', conditions: []},
    sort: [], groupBy: [], layout: {titleFieldId: name.id}, visibility: 'app', shipped: false,
   }}},
  })
  assert.equal(savedView.data.state, 'committed')

  const download = async (appId, format) => (await h.request('/api/v1/records/base-export', {
   method: 'POST', body: {appId, format},
  })).data.content
  const otherBase = JSON.parse(await download(appId, 'json')).base
  assert.equal(otherBase.name, 'CANARY-OTHER-BASE')
  assert.ok(otherBase.views.some(view => view.name === 'CANARY-OTHER-VIEW'))

  for (const format of ['json', 'csv-set']) {
   const content = await download(h.appId, format)
   const texts = format === 'json' ? [content] : csvDownloadEntries(Buffer.from(content, 'base64'))
    .map(entry => new TextDecoder('utf-8', {fatal: true}).decode(entry.bytes))
   assert.ok(texts.some(text => text.includes(businessEmail)), format)
   for (const canary of ['CANARY-OPERATOR', 'CANARY-SESSION', 'CANARY-CREDENTIAL', 'CANARY-CUSTODY', 'CANARY-OTHER-BASE', 'CANARY-OTHER-VIEW']) {
    assert.ok(texts.every(text => !text.includes(canary)), `${format}: ${canary}`)
   }
   if (format === 'json') {
    const snapshot = JSON.parse(content)
    assertPortableJsonSchema(snapshot)
    const {base} = snapshot
    assert.equal(base.id, h.appId)
    assert.equal(base.tables.length, 1)
    const [table] = base.tables
    assert.equal(table.primaryFieldId, h.nameId)
    assert.deepEqual(table.records.map(({id, values}) => [id, values[h.nameId], values[h.statusId]]), [
     [record.ref.recordId, 'Visible business', businessEmail],
    ])
   }
  }
 } finally { await h.close() }
})
contract('RECORDS-006','final capture fences reject row, schema, view, form and current policy changes, and an inserted MANY join without a record version update',async()=>{for(const action of ['row','schema','view','form','policy']){const {h,r,draft,primary}=await setup();try{await addMetadata(h,r,draft.appId);const descriptor=r.registry.get(draft.appId,draft.tables[0].id),prepare=h.db.prepare.bind(h.db);let injected=false;h.db.prepare=sql=>{const statement=prepare(sql);if(/^SELECT 1 WHERE/.test(sql)&&sql.includes('record_views')&&sql.includes('record_forms')){const first=statement.first.bind(statement);statement.first=async(...args)=>{if(!injected){injected=true;if(action==='row')await prepare(`UPDATE "${descriptor.table.tableId}" SET "${descriptor.fields.get(primary.id).column}"='Concurrent changed business'`).run();if(action==='schema')await prepare('UPDATE record_schemas SET version=version+1 WHERE id=?').bind(descriptor.schema.id).run();if(action==='view')await prepare("UPDATE record_views SET definition_json=replace(definition_json,'Saved full grid','Changed view') WHERE app_id=?").bind(draft.appId).run();if(action==='form')await prepare("UPDATE record_forms SET definition_json=replace(definition_json,'Saved entry form','Changed form') WHERE app_id=?").bind(draft.appId).run();if(action==='policy')await prepare('UPDATE authority_policies SET version=version+1 WHERE app_id=?').bind(draft.appId).run()}return first(...args)}}return statement};await assert.rejects(createBaseExport(h.db,r.services)(h.ctx,draft.appId),/stale|changed/);assert.equal(injected,true)}finally{h.close()}}
 {const h=await harness();try{const name=newField('Name'),relation=newField('Peers','relation'),appId=createUlid(),tableId=createUlid();relation.relation={ownerAppId:appId,entityId:tableId,cardinality:'many',onDelete:'restrict'};const r=(await h.create({appId,name:'Join fence',tables:[{id:tableId,label:'People',primaryFieldId:name.id,fields:[name,relation]}]})).r,d=r.registry.get(appId,tableId),row=await add(h,r,d.schema,{[name.id]:'Same row',[relation.id]:[]}),join=d.fields.get(relation.id).join,prepare=h.db.prepare.bind(h.db);let injected=false;h.db.prepare=sql=>{const statement=prepare(sql);if(/^SELECT 1 WHERE/.test(sql)){const first=statement.first.bind(statement);statement.first=async(...args)=>{if(!injected){injected=true;await prepare(`INSERT INTO "${join.table.tableId}"(id,record_id,value,position) VALUES(?,?,?,0)`).bind(createUlid(),row.ref.recordId,row.ref.recordId).run()}return first(...args)}}return statement};await assert.rejects(createBaseExport(h.db,r.services)(h.ctx,appId),/stale|changed/);assert.equal(injected,true)}finally{h.close()}}
})
