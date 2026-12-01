import assert from 'node:assert/strict'
import { launchBaseAuthorityRuntime } from '../../../../tests/helpers/launch-base-authority-runtime.mjs'
import { RECORD_SCHEMA_ENTITY_ID } from '../../../domains/records/contracts.ts'
import { createUlid } from '../../../core/shared/ids.ts'
import { parseCsv } from '../../../domains/portability/csv.ts'
import { templateBase } from '../../../ui/records/schema/templates.ts'
import { installedBrand, ownerTemplates } from './index.ts'

const [template] = ownerTemplates
const runtime = await launchBaseAuthorityRuntime({
  configuration: {
    WORKSPACE_NAME: installedBrand.name,
    WORKSPACE_TIMEZONE: 'America/New_York',
    WORKSPACE_CURRENCY: 'USD',
    WORKSPACE_TEMPLATES: template.id,
  },
})
try {
  assert.equal((await runtime.request('/health')).status, 200, 'Enable the example before building')
  const { cookie } = await runtime.bootstrap()
  const { csrfToken } = await (await runtime.request('/auth/csrf', { headers: { cookie } })).json()
  const renamed = 'Northwind Dispatch & Logistics'
  await runtime.db.prepare("UPDATE workspace SET name=? WHERE id='workspace'").bind(renamed).run()
  for (const path of ['/', '/signin']) {
    const page = await runtime.request(path)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.ok(html.includes(installedBrand.name), path)
    assert.ok(html.includes(installedBrand.description), path)
    assert.ok(html.includes(installedBrand.accent), path)
    const publicName = path === '/' ? 'line' : 'cr-eyebrow'
    assert.ok(html.includes(`<p class="${publicName}">Northwind Dispatch &amp; Logistics`), path)
  }

  async function read(path) {
    const response = await runtime.request(path, { headers: { cookie } })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result))
    return result.data ?? result
  }
  async function post(path, input, status = 200) {
    const response = await runtime.post(path, input, { cookie, 'x-csrf-token': csrfToken })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result.data ?? result
  }

  const { items: apps } = await read('/api/v1/apps')
  const bases = apps.filter(app => app.name === template.name)
  assert.equal(bases.length, 1)
  const appId = bases[0].id
  const { items: tables } = await read(`/api/v1/apps/${appId}/entities`)
  const loads = tables.find(table => table.label === 'Loads')
  assert.ok(loads, 'Loads table was adopted')
  const entityId = loads.id
  const field = label => {
    const match = loads.fields.find(field => field.label === label)
    assert.ok(match, label)
    return match
  }
  const equipment = field('Equipment type')
  const refrigerated = equipment.options.find(option => option.label === 'Refrigerated')
  const dryVan = equipment.options.find(option => option.label === 'Dry van')
  const status = field('Dispatch status')
  const awaiting = status.options.find(option => option.label === 'Awaiting dispatch')
  const dispatched = status.options.find(option => option.label === 'Dispatched')
  const reference = field('Load reference')
  assert.equal(reference.unique, true)
  const pickup = field('Pickup date')
  const values = {
    [reference.id]: 'NW-1042',
    [field('Origin').id]: 'Columbus, OH',
    [field('Destination').id]: 'Toledo, OH',
  }
  const create = (values, status) => post('/api/v1/commands/record.create', {
    commandId: createUlid(),
    input: { appId, entityId, values },
    expected: [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId }, version: loads.version }],
  }, status)
  const rejected = await create(values, 400)
  assert.match(rejected.error.message, /Equipment type.*required/i)
  await create({ ...values, [equipment.id]: refrigerated.id })
  await create({
    ...values, [reference.id]: 'NW-1043', [pickup.id]: '2027-01-15',
    [equipment.id]: dryVan.id, [status.id]: dispatched.id,
  })

  const sorting = fieldId => ({ sort: [{ fieldId, direction: 'asc' }] })
  const list = (appId, tableId, fieldId) => post(`/api/v1/apps/${appId}/entities/${tableId}/query`, sorting(fieldId))
  const { items } = await list(appId, entityId, reference.id)
  assert.equal(items.length, 2)
  assert.equal(items[0].fields[equipment.id].value, refrigerated.id)
  assert.equal(items[0].fields[status.id].value, awaiting.id)
  const search = await read('/api/search?q=Refrigerated')
  assert.deepEqual(search.items.map(hit => hit.name), ['NW-1042'])
  const download = await runtime.post('/api/v1/records/export-csv', {
    appId, entityId, query: sorting(reference.id),
  }, { cookie, 'x-csrf-token': csrfToken, accept: 'text/csv' })
  assert.equal(download.status, 200)
  assert.match(download.headers.get('content-type'), /^text\/csv/)
  const csv = await download.text()
  const { headers, rows } = parseCsv(new TextEncoder().encode(csv))
  assert.deepEqual(headers, ['Load reference', 'Origin', 'Destination', 'Pickup date', 'Equipment type', 'Dispatch status'])
  assert.deepEqual(rows, [
    ['NW-1042', 'Columbus, OH', 'Toledo, OH', '', 'Refrigerated', 'Awaiting dispatch'],
    ['NW-1043', 'Columbus, OH', 'Toledo, OH', '2027-01-15', 'Dry van', 'Dispatched'],
  ])

  const destination = templateBase(template.id)
  destination.name = 'Freight dispatch CSV return'
  const { id: schemaPreview } = await post('/api/v1/records/schema-preview', destination)
  await post('/api/v1/commands/release.adopt', {
    commandId: createUlid(), expected: [], input: { kind: 'manual_schema', previewId: schemaPreview },
  })
  const [target] = destination.tables
  const mergeFieldId = target.primaryFieldId
  const preview = await post('/api/v1/records/import-preview', {
    appId: destination.appId, entityId: target.id, csv, mergeFieldId,
    mapping: target.fields.map(field => ({ column: field.label, fieldId: field.id })),
  })
  assert.deepEqual([preview.creates, preview.updates, preview.rejected, preview.warnings], [2, 0, 0, []])
  assert.equal((await list(destination.appId, target.id, mergeFieldId)).items.length, 0, 'Preview writes no records')
  await post('/api/v1/commands/records.import-commit', {
    commandId: createUlid(), expected: [], input: { previewId: preview.id },
  })
  const { items: restored } = await list(destination.appId, target.id, mergeFieldId)
  const readableValues = (items, fields) => items.map(record => fields.map(field => {
    const cell = record.fields[field.id]
    assert.equal(cell.state, 'value')
    return field.type === 'select' ? field.options.find(option => option.id === cell.value).label : cell.value
  }))
  assert.deepEqual(readableValues(restored, target.fields), readableValues(items, loads.fields))
  console.log('Northwind Freight: branding, first-session base, required equipment, dispatch default, search and every CSV field round-tripped.')
} finally {
  await runtime.close()
}
