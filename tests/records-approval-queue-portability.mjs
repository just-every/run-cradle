import assert from 'node:assert/strict'
import {createUlid} from '../src/core/shared/ids.ts'
import {createApprovalQueues} from '../src/domains/records/approval-queues/service.server.ts'
import {canonicalHash} from '../src/domains/admission/canonical.ts'
import {createBaseExport} from '../src/domains/records/base-transfer/export-json.server.ts'
import {createJsonIdentityPreflight} from '../src/domains/records/base-transfer/json-identities.server.ts'
import {canonicalBaseSnapshot} from '../src/domains/records/base-transfer/json-format.ts'
import {previewJsonImport} from '../src/domains/records/base-transfer/plan-json.ts'
import {prepareJsonSource} from '../src/domains/records/base-transfer/source-json.ts'
import {streamBaseJson} from '../src/domains/records/base-transfer/stream-formats.server.ts'
import {RECORD_SCHEMA_ENTITY_ID} from '../src/domains/records/contracts.ts'
import {schemaTrashService} from '../src/domains/records/trash/schema-service.server.ts'
import {purgeExpiredSchema} from '../src/domains/records/trash/schema-purge.server.ts'
import {newField} from '../src/ui/records/schema/templates.ts'
import {contract} from './contract.mjs'
import {applyPreview} from './helpers/base-exit-runtime.mjs'
import {assertPortableJsonSchema} from './helpers/json-schema-assert.mjs'
import {add, harness} from './helpers/records-manual-harness.mjs'

contract('RECORDS-005 RECORDS-006 IFACE-001 IFACE-002', 'base JSON preserves approval queues through copy, fresh return, Undo and table Trash', async () => {
  const source = await harness()
  const fresh = await harness()
  try {
    const appId = createUlid(), entityId = createUlid()
    const title = newField('Request'), reviewer = newField('Reviewer', 'person'), status = newField('Status', 'select')
    const pending = createUlid(), approved = createUlid()
    status.options = [{id: pending, label: 'Pending'}, {id: approved, label: 'Approved'}]
    const extra = newField('Other item')
    const {r} = await source.create({appId, name: 'Approvals', tables: [{
      id: entityId, label: 'Requests', primaryFieldId: title.id, fields: [title, reviewer, status],
    }, {id: createUlid(), label: 'Other items', primaryFieldId: extra.id, fields: [extra]}]})
    const schema = r.registry.get(appId, entityId).schema
    await add(source, r, schema, {[title.id]: 'Request 1', [status.id]: pending})
    const definition = {
      name: 'My pending requests', titleFieldId: title.id, detailFieldIds: [title.id, reviewer.id, status.id],
      condition: {fieldId: status.id, value: pending}, viewerFieldId: reviewer.id,
      actions: [{id: createUlid(), label: 'Approve', changes: {[status.id]: approved}, comment: 'Approved through the queue.'}],
    }
    const queues = createApprovalQueues(source.db, r.policy, r.registry, r.services.reader)
    const command = {commandId: createUlid(), input: {appId, entityId, definition},
      expected: [{ref: {appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId}, version: schema.version}]}
    const hash = await canonicalHash(command)
    const saved = await queues.configurations.prepare(source.ctx, command, hash)
    await r.admission.commit(source.ctx, {
      commandId: command.commandId, action: 'approval-queue.save', appId, canonicalInputHash: hash,
      permit: {...saved.permit, action: 'approval-queue.save'}, guards: saved.guards, mutations: [saved.mutation],
      audit: [], events: [], outbox: [], committedResult: saved.next,
    })
    const fieldRemoval = await r.manual.read(source.ctx, appId)
    fieldRemoval.tables[0].fields = fieldRemoval.tables[0].fields.filter(field => field.id !== status.id)
    const impact = (await r.manual.preview(source.ctx, fieldRemoval)).impacts.find(item => item.entityId === entityId)
    assert.ok(impact.dependencies.some(item => item.id === saved.next.id && item.name === definition.name))
    assert.match(impact.refusals.join(' '), /Edit approval queue.*Status/)

    const exporter = createBaseExport(source.db, r.services)
    const snapshot = await exporter(source.ctx, appId)
    const chunks = []
    for await (const chunk of streamBaseJson(await exporter.prepare(source.ctx, appId))) chunks.push(chunk)
    const streamed = JSON.parse(Buffer.concat(chunks))
    assertPortableJsonSchema(streamed)
    assert.equal(canonicalBaseSnapshot(streamed), canonicalBaseSnapshot(snapshot))
    assert.deepEqual(streamed.base.approvalQueues, [{id: saved.next.id, tableId: entityId, version: 1, definition}])
    const artifact = {filename: 'approval-base.json', bytes: Buffer.concat(chunks)}
    const imported = prepareJsonSource(artifact)
    const invalid = structuredClone(streamed)
    invalid.base.approvalQueues[0].definition.actions[0].changes[status.id] = createUlid()
    assert.throws(() => prepareJsonSource({...artifact, bytes: Buffer.from(JSON.stringify(invalid))}), /option/i)

    const copyIds = await createJsonIdentityPreflight(source.db, r.registry).allocate(imported)
    const copied = await applyPreview(source, previewJsonImport(imported, {name: ''}, copyIds))
    const copy = (await createBaseExport(source.db, copied.r.services)(source.ctx, copyIds.appId)).base.approvalQueues[0]
    const newTable = copyIds.tables[entityId]
    assert.notEqual(copy.id, saved.next.id)
    assert.equal(copy.tableId, newTable.entityId)
    assert.deepEqual(copy.definition, {
      ...definition, titleFieldId: newTable.fields[title.id], viewerFieldId: newTable.fields[reviewer.id],
      detailFieldIds: definition.detailFieldIds.map(id => newTable.fields[id]),
      condition: {fieldId: newTable.fields[status.id], value: newTable.options[status.id].Pending},
      actions: [{...definition.actions[0], changes: {[newTable.fields[status.id]]: newTable.options[status.id].Approved}}],
    })

    const destination = await fresh.runtime()
    const preserveIds = await createJsonIdentityPreflight(fresh.db, destination.registry).allocate(imported)
    const restored = await applyPreview(fresh, previewJsonImport(imported, {name: ''}, preserveIds))
    assert.equal(canonicalBaseSnapshot(await createBaseExport(fresh.db, restored.r.services)(fresh.ctx, appId)),
      canonicalBaseSnapshot(snapshot))
    let undo = await restored.service.undo(fresh.ctx, restored.job.id)
    while (undo.state === 'undoing') undo = await restored.service.resume(fresh.ctx, restored.job.id)
    assert.equal(undo.state, 'undone')
    assert.equal((await fresh.db.prepare('SELECT id FROM record_approval_queues WHERE app_id=?').bind(appId).first()), null)

    const tableRemoval = await copied.r.manual.read(source.ctx, appId)
    tableRemoval.tables = tableRemoval.tables.filter(table => table.id !== entityId)
    const moveToTrash = async runtime => {
      const preview = await runtime.manual.preview(source.ctx, tableRemoval)
      const impact = preview.impacts.find(item => item.entityId === entityId)
      assert.ok(impact.dependencies.some(item => item.id === saved.next.id && item.name === definition.name))
      await runtime.manual.adopt(source.ctx, createUlid(), preview.id)
      return source.runtime()
    }
    const trashed = await moveToTrash(copied.r)
    assert.equal((await createBaseExport(source.db, trashed.services)(source.ctx, appId)).base.approvalQueues, undefined)
    const trash = schemaTrashService(source.db, trashed.services, trashed.admission)
    const held = (await trash.list(source.ctx, appId)).find(item => item.kind === 'table' && item.id === entityId)
    await trash.restore(source.ctx, {kind: 'table', commandId: createUlid(), appId, entityId, recordId: entityId, version: held.version})
    const alive = await source.runtime()
    const afterRestore = await createBaseExport(source.db, alive.services)(source.ctx, appId)
    assert.deepEqual(afterRestore.base.approvalQueues, snapshot.base.approvalQueues)
    const trashedAgain = await moveToTrash(alive)
    await purgeExpiredSchema(source.db, trashedAgain.admission, Date.parse(held.expiresAt) + 60000)
    assert.equal(await source.db.prepare('SELECT id FROM record_approval_queues WHERE id=?').bind(saved.next.id).first(), null)
    assert.ok(await source.db.prepare('SELECT id FROM record_approval_queues WHERE id=?').bind(copy.id).first())
  } finally {
    await fresh.close()
    await source.close()
  }
})
