import assert from 'node:assert/strict'
import test from 'node:test'
import { add, harness } from '../../tests/helpers/records-manual-harness.mjs'
import { createUlid } from '../../src/core/shared/ids.ts'
import { parseCsv } from '../../src/domains/portability/csv.ts'
import { installationTemplates } from './record-templates.ts'

test('[RECORDS-004] Northwind service lanes are searchable and all load fields survive a CSV round trip', async () => {
  const storage = await harness()
  try {
    const [template] = installationTemplates
    const appId = createUlid()
    const [loads] = template.tables(appId)
    const { r } = await storage.create({ appId, name: template.name, tables: [loads] })
    const { schema } = r.registry.get(appId, loads.id)
    const field = label => schema.fields.find(entry => entry.label === label)
    const option = (field, label) => field.options.find(entry => entry.label === label).id
    const reference = field('Load reference')
    const lane = field('Service lane')
    const status = field('Dispatch status')
    const cleveland = option(lane, 'Cleveland lakefront')
    const dayton = option(lane, 'Dayton relay')
    const awaiting = option(status, 'Awaiting dispatch')
    const assigned = option(status, 'Assigned')

    const pickup = field('Pickup date')
    const tractor = field('Tractor number')
    const first = await add(storage, r, schema, {
      [reference.id]: 'NW-1042', [lane.id]: cleveland,
      [pickup.id]: '2026-12-07', [tractor.id]: 'OH-018',
    })
    const second = await add(storage, r, schema, { [reference.id]: 'NW-1043', [lane.id]: dayton, [status.id]: assigned })
    assert.equal(first.fields[status.id].value, awaiting)
    assert.equal(second.fields[status.id].value, assigned)

    const scope = await r.policy.scope(storage.ctx, { appId, entityId: schema.id, purpose: 'read' })
    const query = { sort: [{ fieldId: reference.id, direction: 'asc' }] }
    const { items } = await r.services.reader.query(storage.ctx, scope, query)
    assert.deepEqual(items.map(row => [row.id, row.fields[lane.id].value]), [[first.id, cleveland], [second.id, dayton]])
    const { results } = await r.services.search(storage.ctx, appId, 'lakefr')
    assert.deepEqual(results.flatMap(table => table.items.map(row => row.id)), [first.id])

    const exported = await r.csv.exportCsv(storage.ctx, { appId, entityId: schema.id, query })
    const download = await r.csv.exportDownload(storage.ctx, { appId, entityId: schema.id, query }, 'csv')
    assert.equal(await download.text(), exported.csv)
    const csv = parseCsv(new TextEncoder().encode(exported.csv))
    assert.deepEqual(csv.headers, ['Load reference', 'Service lane', 'Pickup date', 'Tractor number', 'Dispatch status'])
    assert.deepEqual(csv.rows, [
      ['NW-1042', 'Cleveland lakefront', '2026-12-07', 'OH-018', 'Awaiting dispatch'],
      ['NW-1043', 'Dayton relay', '', '', 'Assigned'],
    ])

    const copyId = createUlid()
    const [copyTable] = template.tables(copyId)
    const { r: destination } = await storage.create({ appId: copyId, name: 'Imported dispatch loads', tables: [copyTable] })
    const { schema: copy } = destination.registry.get(copyId, copyTable.id)
    const copyField = label => copy.fields.find(entry => entry.label === label)
    const copyReference = copyField('Load reference')
    const copyLane = copyField('Service lane')
    const copyStatus = copyField('Dispatch status')
    const target = { appId: copyId, entityId: copy.id }
    const preview = await destination.csv.preview(storage.ctx, {
      ...target, csv: exported.csv, mergeFieldId: copyReference.id,
      mapping: copy.fields.map(field => ({ column: field.label, fieldId: field.id })),
    })
    assert.deepEqual([preview.creates, preview.updates, preview.rejected], [2, 0, 0])
    await destination.csv.commit(storage.ctx, createUlid(), preview.id)
    const copyScope = await destination.policy.scope(storage.ctx, { ...target, purpose: 'read' })
    const copyQuery = { sort: [{ fieldId: copyReference.id, direction: 'asc' }] }
    const { items: imported } = await destination.services.reader.query(storage.ctx, copyScope, copyQuery)
    assert.notEqual(cleveland, option(copyLane, 'Cleveland lakefront'))
    assert.deepEqual(imported.map(row => copy.fields.map(field => row.fields[field.id].value)), [
      ['NW-1042', option(copyLane, 'Cleveland lakefront'), '2026-12-07', 'OH-018', option(copyStatus, 'Awaiting dispatch')],
      ['NW-1043', option(copyLane, 'Dayton relay'), null, null, option(copyStatus, 'Assigned')],
    ])
    assert.equal((await destination.csv.exportCsv(storage.ctx, { ...target, query: copyQuery })).csv, exported.csv)
  } finally {
    storage.close()
  }
})
