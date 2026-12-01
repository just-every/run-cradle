import {jsonLimitCase} from './helpers/base-json-limits.mjs'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {contract} from './contract.mjs'
import {openImportD1} from './helpers/records-import-d1-runtime.mjs'
import {harness} from './helpers/records-manual-harness.mjs'
import {portableFixture,id} from './helpers/base-exit-fixture.mjs'
import {invalidMetadataCases,invalidMetadataOverrides,whitespaceMetadataFixture} from './helpers/base-json-metadata-fixture.mjs'
import {draftSchema} from '../src/domains/records/manual/contracts.ts'
import {prepareJsonSource,allocateJsonIdentities} from '../src/domains/records/base-transfer/source-json.ts'
import {previewJsonImport} from '../src/domains/records/base-transfer/plan-json.ts'
import {exitPreviewService} from './helpers/base-exit-preview-service.mjs'
import {applyPreview} from './helpers/base-exit-runtime.mjs'
import {createBaseExport} from '../src/domains/records/base-transfer/export-json.server.ts'
import {schemaOnlyBase} from '../src/domains/records/base-transfer/schema-only.ts'
import {createUlid} from '../src/core/shared/ids.ts'
contract('RECORDS-005 RECORDS-006','padded native JSON metadata refuses actual D1 upload preflight before writes',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'base-json-metadata-'));let runtime
 try{
  runtime=await openImportD1(directory,true);const h=await harness({...runtime,close:()=>{}});let writeAttempts=0
  // D1's own request bookkeeping changes total_changes() even for a SELECT.
  // Observe all application SQL while still executing real D1 reads.
  const readonly={prepare(sql){if(!/^\s*SELECT\b/i.test(sql)){writeAttempts++;throw new Error('Upload attempted a database write')};return h.db.prepare(sql)},batch(){writeAttempts++;throw new Error('Upload attempted a database batch')}},service=(await exitPreviewService(readonly,previewJsonImport)).service
  async function databaseSnapshot(){const tables=(await h.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results;return JSON.stringify(await Promise.all(tables.map(async table=>({table,rows:(await h.db.prepare('SELECT * FROM "'+table.name.replaceAll('"','""')+'"').all()).results}))))}
  const before=await databaseSnapshot()
  const upload=(snapshot,options={name:snapshot.base.name})=>{const source=prepareJsonSource({filename:'padded.json',bytes:new TextEncoder().encode(JSON.stringify(snapshot))});return service.uploadPreview(h.ctx,source,options,allocateJsonIdentities(snapshot,'copy'))}
  for(const [name,mutate]of invalidMetadataCases){const snapshot=portableFixture();mutate(snapshot);await assert.rejects(async()=>upload(snapshot),undefined,name);assert.equal(writeAttempts,0,name)}
  for(const [name,options]of invalidMetadataOverrides){await assert.rejects(async()=>upload(portableFixture(),options),undefined,name);assert.equal(writeAttempts,0,name)}
  for(const [kind,current,limit,allowed]of [['tables',21,'tables',20],['fields',81,'fields',80],['records',10001,'records',10000],['cell',100001,'cellCharacters',100000]]){await assert.rejects(async()=>upload(jsonLimitCase(kind,current)),new RegExp(`LIMIT ${limit} value ${allowed} CURRENT ${current}`));assert.equal(writeAttempts,0,kind)}
  const overBytes=jsonLimitCase('tableBytes',0),actualBytes=Buffer.byteLength(JSON.stringify(overBytes.base.tables[0]));await assert.rejects(async()=>upload(overBytes),new RegExp(`LIMIT tableBytes value 10485760 CURRENT ${actualBytes}`));assert.equal(writeAttempts,0)
  const input=whitespaceMetadataFixture(),preview=await upload(input,{name:''});assert.deepEqual(draftSchema.parse(preview.schemaDraft),preview.schemaDraft);assert.equal(preview.records.find(row=>row.rowKey===id(10)).fields[preview.identities.tables[id(2)].fields[id(3)]],' \tTwin\r\n ');assert.equal(preview.schemaDraft.tables[0].fields[0].options[0].label,' Current ');assert.equal(preview.schemaDraft.tables[0].incomingRelations[0].label,' Contacts ');assert.equal(preview.portableForms[0].title,' Create company ');assert.equal(writeAttempts,0);assert.equal(await databaseSnapshot(),before)

 }finally{await runtime?.close();await rm(directory,{recursive:true,force:true})}
})

contract('VIEW-017', 'Native base copies remap List levels and their typed query fields', () => {
 const snapshot = portableFixture()
 const root = snapshot.base.views[0]
 root.display = 'list'
 root.groupBy = []
 root.listLevels = [{
  entityId: id(20), parentFieldId: id(22), titleFieldId: id(21), fields: [id(21), id(24)],
  filter: { kind: 'condition', fieldId: id(22), op: 'eq', value: { appId: id(1), entityId: id(2), recordId: id(10) } },
  sort: [{ fieldId: id(24), direction: 'desc' }],
 }]
 const source = prepareJsonSource({ filename: 'list.json', bytes: new TextEncoder().encode(JSON.stringify(snapshot)) })
 const ids = allocateJsonIdentities(snapshot, 'copy')
 const copied = previewJsonImport(source, { name: snapshot.base.name }, ids)
 const parent = ids.tables[id(2)], child = ids.tables[id(20)]
 assert.deepEqual(copied.portableViews.find(view => view.id === ids.views[root.id]).listLevels, [{
  entityId: child.entityId, parentFieldId: child.fields[id(22)], titleFieldId: child.fields[id(21)],
  fields: [child.fields[id(21)], child.fields[id(24)]],
  filter: { kind: 'condition', fieldId: child.fields[id(22)], op: 'eq', value: { appId: ids.appId, entityId: parent.entityId, recordId: parent.records[id(10)] } },
  sort: [{ fieldId: child.fields[id(24)], direction: 'desc' }],
 }])
 root.listLevels[0].parentFieldId = id(21)
 assert.throws(() => prepareJsonSource({ filename: 'list.json', bytes: new TextEncoder().encode(JSON.stringify(snapshot)) }), /invalid List parent link/)
})

contract('VIEW-017 RECORDS-005 RECORDS-006', 'Native import preserves a self-linked outline and exports each saved query', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'base-list-return-'))
 let runtime
 try {
  runtime = await openImportD1(directory, true)
  const h = await harness({ ...runtime, close: () => {} })
  const appId = id(300), tableId = id(301), title = id(302), parent = id(303), rootId = id(304), childId = id(305), viewId = id(306), note = id(307)
  const filter = { kind: 'all', conditions: [] }
  const level = { entityId: tableId, parentFieldId: parent, titleFieldId: title, fields: [title, note], filter, sort: [{ fieldId: title, direction: 'desc' }] }
  const snapshot = { format: 'cradle-base', version: 1, envelope: { capturedAt: '2026-10-08T00:00:00.000Z' }, base: {
   id: appId, name: 'Portable hierarchy', tables: [{ id: tableId, label: 'Work items', primaryFieldId: title,
    fields: [{ id: title, label: 'Work item', type: 'text', required: true, unique: false },
     { id: parent, label: 'Parent row', type: 'relation', required: false, unique: false, relation: { tableId, cardinality: 'one', onDelete: 'restrict' } },
     { id: note, label: 'Notes', type: 'text', required: false, unique: false }],
    incomingRelations: [], records: [{ id: rootId, values: { [title]: 'Phase', [parent]: null, [note]: null } }, { id: childId, values: { [title]: 'Step', [parent]: rootId, [note]: 'Scoped note' } }],
   }], views: [{ id: viewId, tableId, name: 'Work outline', display: 'list', fields: [title], filter, sort: [], groupBy: [], layout: { titleFieldId: title }, visibility: 'app',
    listLevels: [level, { ...level, filter: { kind: 'condition', fieldId: parent, op: 'eq', value: { appId, entityId: tableId, recordId: childId } } }],
   }], forms: [],
  } }
  const source = prepareJsonSource({ filename: 'hierarchy.json', bytes: new TextEncoder().encode(JSON.stringify(snapshot)) })
  const schemaOnly = schemaOnlyBase(snapshot)
  assert.deepEqual(schemaOnly.snapshot.base.views[0].listLevels[1].filter, filter)
  assert.deepEqual(schemaOnly.omissions.filter(note => note.includes('List level')), ['Work items · Work outline: clear the List level filter that references excluded records.'])
  for (const mode of ['preserve', 'copy']) {
   const ids = allocateJsonIdentities(snapshot, mode)
   const preview = previewJsonImport(source, { name: snapshot.base.name }, ids)
   const { r, job, service } = await applyPreview(h, preview)
   assert.equal((await service.status(h.ctx, job.id)).reconciliation.ok, true)
   const table = ids.tables[tableId], view = await r.services.metadata.readView(h.ctx, ids.views[viewId])
   const { records } = await r.services.metadata.viewQuery(h.ctx, view, { limit: 20 })
   assert.deepEqual(records.items.map(record => record.id), [table.records[rootId]])
   const branch = await r.services.metadata.listBranch(h.ctx, view, { path: [table.records[rootId]] })
   assert.deepEqual(branch.records.items.map(record => record.id), [table.records[childId]])
   const exporter = createBaseExport(h.db, r.services)
   for (const exported of [await exporter(h.ctx, ids.appId), (await exporter.prepare(h.ctx, ids.appId)).snapshot]) {
    assert.deepEqual(exported.base.views, preview.portableViews)
   }
   if (mode === 'preserve') {
    const draft = await r.manual.read(h.ctx, ids.appId)
    const noParent = structuredClone(draft)
    noParent.tables[0].fields = noParent.tables[0].fields.filter(field => field.id !== parent)
    const blocked = await r.manual.preview(h.ctx, noParent)
    assert.match(blocked.impacts.flatMap(impact => impact.refusals ?? []).join(' '), /Saved List Work outline uses this parent link/)
    draft.tables[0].fields = draft.tables[0].fields.filter(field => field.id !== note)
    const change = await r.manual.preview(h.ctx, draft)
    await r.manual.adopt(h.ctx, createUlid(), change.id)
    const updated = await h.runtime()
    const updatedView = await updated.services.metadata.readView(h.ctx, view.id)
    assert.equal(updatedView.version, view.version + 1)
    assert.deepEqual(updatedView.listLevels.map(level => level.fields), [[title], [title]])
    assert.equal((await createBaseExport(h.db, updated.services)(h.ctx, ids.appId)).base.views[0].listLevels.length, 2)
   }
  }
 } finally { await runtime?.close(); await rm(directory, { recursive: true, force: true }) }
})
