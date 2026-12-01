import { createHash } from 'node:crypto'
import { createUlid } from '../../src/core/shared/ids.ts'
import { compileSchema } from '../../src/domains/records/descriptors.server.ts'
import { ownerRules } from '../../src/domains/records/manual/authority.server.ts'
import { newField } from '../../src/ui/records/schema/templates.ts'
import { createFixtureAuth } from './base-fixture-auth.mjs'

export async function recordsPrintFixture(h) {
  const owner = '00000000000000000000000981'
  const viewer = createUlid()
  const appId = createUlid()
  const now = new Date().toISOString()
  const base = { appId, version: 1, createdAt: now, updatedAt: now, physicalRevision: 'print-browser',
    lifecycle: { states: ['active'], initial: 'active', transitions: [] } }
  const customer = newField('Customer name')
  const customers = compileSchema({ ...base, id: createUlid(), label: 'Customers', primaryFieldId: customer.id, fields: [customer] }, () => undefined)
  const name = newField('Order')
  const amount = newField('Order value', 'number')
  const approved = newField('Approved', 'boolean')
  const stage = newField('Stage', 'select')
  // The saved query sorts groups by stored select ID. Use ordered IDs so the
  // PDF assertion can verify the exact group and record order.
  stage.options = [{ id: createUlid(1), label: 'Ready' }, { id: createUlid(2), label: 'Waiting' }]
  const secret = newField('Internal margin', 'number')
  const notes = newField('Warehouse notes')
  const photo = newField('Inspection image', 'attachment')
  const link = newField('Linked customer', 'relation')
  link.relation = { ownerAppId: appId, entityId: customers.descriptor.schema.id, cardinality: 'one', onDelete: 'restrict' }
  const schema = { ...base, id: createUlid(), label: 'Print orders', primaryFieldId: name.id,
    fields: [name, amount, approved, stage, secret, notes, photo, link] }
  const orders = compileSchema(schema, () => customers.descriptor)
  const entityId = schema.id

  for (const compiled of [customers, orders]) {
    for (const sql of compiled.sql) await h.db.prepare(sql).run()
    const item = compiled.descriptor.schema
    await h.db.prepare('INSERT INTO record_schemas VALUES(?,?,?,?,?,?,?)')
      .bind(item.id, appId, 1, item.physicalRevision, JSON.stringify(item), now, now).run()
  }
  const customerId = createUlid()
  const customerTable = customers.descriptor
  await h.db.prepare(`INSERT INTO "${customerTable.table.tableId}"
    (id,version,created_at,updated_at,lifecycle,schema_version,"${customerTable.fields.get(customer.id).column}")
    VALUES(?,1,?,?,'active',1,?)`).bind(customerId, now, now, 'Northstar Supply').run()
  const columns = [name, amount, approved, stage, secret, notes, link].map(field => `"${orders.descriptor.fields.get(field.id).column}"`)
  const insert = h.db.prepare(`INSERT INTO "${orders.descriptor.table.tableId}"
    (id,version,created_at,updated_at,lifecycle,schema_version,${columns.join(',')}) VALUES(?,1,?,?,'active',1,?,?,?,?,?,?,?)`)
  const recordId = createUlid()
  const restrictedRecordId = createUlid()
  const rows = Array.from({ length: 201 }, (_, i) => insert.bind(i === 0 ? recordId : createUlid(), now, now,
    `Visible PO-${String(i + 1).padStart(3, '0')}`, i === 0 ? '125.25' : i === 1 ? '-5.25' : '1',
    1, stage.options[i < 100 ? 0 : 1].id, '982345.67', 'Omitted column marker', i === 0 ? customerId : null))
  rows.push(insert.bind(createUlid(), now, now, 'Excluded by saved filter', '444444', 0, stage.options[0].id, '982345.67', null, null))
  rows.push(insert.bind(restrictedRecordId, now, now, 'Restricted order marker', '777777', 1, stage.options[0].id, '982345.67', null, null))
  for (let i = 0; i < rows.length; i += 50) await h.db.batch(rows.slice(i, i + 50))

  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlYQAAAAASUVORK5CYII=', 'base64')
  const fileId = createUlid()
  const fileKey = `private/${fileId}/print.png`
  const bucket = await h.runtime.getR2Bucket('FILES')
  await bucket.put(fileKey, image)
  await h.db.prepare(`INSERT INTO evidence_files
    (id,app_id,entity_id,record_id,field_ids,filename,media_type,bytes,sha256,object_key,state,version,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,'available',1,?,?)`).bind(fileId, appId, entityId, recordId, JSON.stringify([photo.id]),
    'Inspection-photo.png', 'image/png', image.length, createHash('sha256').update(image).digest('hex'), fileKey, now, now).run()
  await h.db.prepare(`INSERT INTO "${orders.descriptor.fields.get(photo.id).join.table.tableId}" (id,record_id,value,position) VALUES(?,?,?,0)`)
    .bind(createUlid(), recordId, fileId).run()

  const view = { ...base, id: createUlid(), entityId, name: 'Approved orders for print', display: 'grid',
    fields: [name.id, amount.id, secret.id], filter: { kind: 'condition', fieldId: approved.id, op: 'eq', value: true },
    sort: [{ fieldId: name.id, direction: 'asc' }], groupBy: [stage.id], layout: { titleFieldId: name.id },
    visibility: 'app', shipped: false, summaries: [{ fieldId: amount.id, aggregate: 'sum' }, { fieldId: secret.id, aggregate: 'sum' }] }
  delete view.physicalRevision
  delete view.lifecycle
  const privateView = { ...view, id: createUlid(), name: 'Private print view', visibility: 'private' }
  const policyId = createUlid(), time = Date.now()
  const rules = ownerRules(viewer, [schema, customerTable.schema]).map(rule => ({
    ...rule, purposes: ['read'], writableFields: [], actions: [],
    readableFields: rule.readableFields.filter(id => id !== secret.id),
    rows: rule.entityId === entityId ? { kind: 'condition', fieldId: name.id, op: 'ne', value: 'Restricted order marker' } : rule.rows,
  }))
  await h.db.batch([
    h.db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)')
      .bind(viewer, time, time, 'Restricted print viewer', 'print-viewer@example.test'),
    h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)")
      .bind(viewer, viewer, time, time),
    h.db.prepare('INSERT INTO authority_policies(id,app_id,name,rules_json,version,created_at,updated_at) VALUES(?,?,?,?,1,?,?)')
      .bind(policyId, appId, 'Print viewer', JSON.stringify(rules), time, time),
    h.db.prepare("INSERT INTO authority_memberships(principal_id,app_id,policy_id,legacy,state,version) VALUES(?,?,?,0,'active',1)")
      .bind(viewer, appId, policyId),
    ...[view, privateView].map(item => h.db.prepare(`INSERT INTO record_views
      (id,app_id,entity_id,definition_json,owner_id,visibility,version,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?)`)
      .bind(item.id, appId, entityId, JSON.stringify(item), owner, item.visibility, now, now)),
  ])
  const auth = await createFixtureAuth(h.db, {
    appOrigin: h.origin, sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development',
  }, viewer)
  const { cookie } = await auth.signIn()
  return { cookie, appId, entityId, recordId, restrictedRecordId, view, privateView }
}
