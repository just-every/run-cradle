import assert from 'node:assert/strict'
import test from 'node:test'
import { add, harness } from '../../tests/helpers/records-manual-harness.mjs'
import { createUlid } from '../../src/core/shared/ids.ts'
import { parseCsv } from '../../src/domains/portability/csv.ts'
import { installationTemplates } from './record-templates.ts'

test('the Northwind schema carries service lanes through list, search and CSV and respects dispatch defaults', async () => {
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

    const first = await add(storage, r, schema, { [reference.id]: 'NW-1042', [lane.id]: cleveland })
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
    const csv = parseCsv(new TextEncoder().encode(exported.csv))
    const columns = [reference, lane, status].map(({ label }) => csv.headers.indexOf(label))
    assert.deepEqual(csv.rows.map(row => columns.map(index => row[index])), [
      ['NW-1042', 'Cleveland lakefront', 'Awaiting dispatch'],
      ['NW-1043', 'Dayton relay', 'Assigned'],
    ])
  } finally {
    storage.close()
  }
})
