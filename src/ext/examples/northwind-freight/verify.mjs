import assert from 'node:assert/strict'
import { launchBaseAuthorityRuntime } from '../../../../tests/helpers/launch-base-authority-runtime.mjs'
import { RECORD_SCHEMA_ENTITY_ID } from '../../../domains/records/contracts.ts'
import { createUlid } from '../../../core/shared/ids.ts'
import { parseCsv } from '../../../domains/portability/csv.ts'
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
  for (const path of ['/', '/signin']) {
    const page = await runtime.request(path)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.ok(html.includes(installedBrand.name), path)
    assert.ok(html.includes(installedBrand.description), path)
    assert.ok(html.includes(installedBrand.accent), path)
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
  const status = field('Dispatch status')
  const awaiting = status.options.find(option => option.label === 'Awaiting dispatch')
  const values = {
    [field('Load reference').id]: 'NW-1042',
    [field('Origin').id]: 'Columbus, OH',
    [field('Destination').id]: 'Toledo, OH',
  }
  const create = (values, status) => post('/api/v1/commands/record.create', {
    commandId: createUlid(),
    input: { appId, entityId, values },
    expected: [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId }, version: loads.version }],
  }, status)
  await create(values, 400)
  await create({ ...values, [equipment.id]: refrigerated.id })

  const { items } = await post(`/api/v1/apps/${appId}/entities/${entityId}/query`, {})
  assert.equal(items.length, 1)
  assert.equal(items[0].fields[equipment.id].value, refrigerated.id)
  assert.equal(items[0].fields[status.id].value, awaiting.id)
  const search = await read('/api/search?q=Refrigerated')
  assert.deepEqual(search.items.map(hit => hit.name), ['NW-1042'])
  const { csv } = await post('/api/v1/records/export-csv', { appId, entityId, query: {} })
  const { headers, rows } = parseCsv(new TextEncoder().encode(csv))
  assert.deepEqual(rows.map(row => [row[headers.indexOf('Equipment type')], row[headers.indexOf('Dispatch status')]]), [['Refrigerated', 'Awaiting dispatch']])
  console.log('Northwind Freight: branding, first-session base, required equipment type, dispatch default, list, search and CSV passed.')
} finally {
  await runtime.close()
}
