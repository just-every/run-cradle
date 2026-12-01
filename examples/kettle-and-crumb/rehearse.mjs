import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chromium, expect} from '@playwright/test'
import {createUlid as id} from '../../src/core/shared/ids.ts'
import {readDevKey, signInAs} from '../../vendor/base/modules/operator-auth/dev/sign-in-as.mjs'

const [mode, directory, address] = process.argv.slice(2)
assert.ok(['prepare', 'verify', 'restored'].includes(mode) && directory && address,
  'Usage: node rehearse.mjs prepare|verify|restored CHECKOUT http://127.0.0.1:PORT')
const origin = new URL(address)
assert.ok(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  && origin.port && !origin.username && !origin.password && origin.pathname === '/'
  && !origin.search && !origin.hash, 'Use the plain loopback origin of the local dev checkout')
const command = (input, expected = []) => ({commandId: id(), input, expected})
const baseName = 'Wholesale dispatch'
const orderName = 'Kōwhai Café morning order'
const packingNote = 'Kōwhai Café: deliver 12 country sourdough loaves by 07:00.\n'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const devKey = await readDevKey(directory)

async function session(browser, as) {
  const context = await browser.newContext({baseURL: origin.origin})
  const {cookies} = await signInAs({origin, key: devKey, as})
  await context.addCookies(cookies.filter(cookie => cookie.value).map(cookie => ({...cookie, url: origin.origin})))
  const request = context.request
  const csrf = await request.get('/auth/csrf')
  assert.equal(csrf.status(), 200)
  const headers = {origin: origin.origin, 'x-csrf-token': (await csrf.json()).csrfToken}
  const post = (path, data, accept = 'application/json') => request.post(path, {data, headers: {...headers, accept}})
  const put = (path, data) => request.put(path, {data, headers: {...headers, 'content-type': 'text/plain'}})
  const json = async (path, input) => {
    const response = input === undefined ? await request.get(path) : await post(path, input)
    const body = await response.json()
    assert.equal(response.status(), 200, path + ' ' + (body.error?.message ?? ''))
    return body.data
  }
  return {context, request, post, put, json}
}

function field(label, type, properties = {}) {
  return {id: id(), label, type, required: false, unique: false, ...properties}
}

async function createBase(owner, name, tableLabel, fields) {
  const appId = id(), entityId = id()
  const preview = await owner.json('/api/v1/records/schema-preview', {
    appId, name, tables: [{id: entityId, label: tableLabel, primaryFieldId: fields[0].id, fields}],
  })
  const adopted = await owner.json('/api/v1/commands/release.adopt', command({kind: 'manual_schema', previewId: preview.id}))
  assert.equal(adopted.state, 'committed')
}

async function discover(owner) {
  const apps = (await owner.json('/api/v1/apps')).items
  const base = apps.find(app => app.name === baseName)
  assert.ok(base, 'Wholesale dispatch base exists')
  const entities = '/api/v1/apps/' + base.id + '/entities'
  const schema = (await owner.json(entities)).items.find(table => table.label === 'Café orders')
  assert.ok(schema, 'Café orders table exists')
  const path = entities + '/' + schema.id
  const {fields, version} = await owner.json(path)
  return {
    appId: base.id, entityId: schema.id, version, path,
    fields: Object.fromEntries(fields.map(field => [field.label, field])),
  }
}

function createOrder({appId, entityId, version}, values) {
  return command({appId, entityId, values}, [
    {ref: {appId, entityId: '00000000000000000000000001', recordId: entityId}, version},
  ])
}

async function prepare(owner) {
  const apps = (await owner.json('/api/v1/apps')).items
  assert.ok(!apps.some(app => [baseName, 'Bakery office'].includes(app.name)), 'Prepare requires an installation without the example bases')
  const options = ['Central isthmus', 'North Shore', 'East Auckland'].map(label => ({id: id(), label}))
  const stages = ['Awaiting bake list', 'Ready for loading', 'Delivered'].map(label => ({id: id(), label}))
  await createBase(owner, baseName, 'Café orders', [
    field('Order', 'text', {required: true}),
    field('Delivery run', 'select', {required: true, options}),
    field('Dispatch stage', 'select', {required: true, options: stages, defaultValue: stages[0].id}),
    field('Packing note', 'attachment'),
  ])
  await createBase(owner, 'Bakery office', 'Supplier costs', [field('Supplier', 'text')])

  const table = await discover(owner)
  const fields = table.fields
  const values = {[fields.Order.id]: orderName, [fields['Delivery run'].id]: options[1].id}
  const created = (await owner.json('/api/v1/commands/record.create', createOrder(table, values))).value
  const bytes = Buffer.from(packingNote)
  const upload = (await owner.json('/api/v1/commands/upload.begin', command({
    appId: table.appId, subject: created.ref, filename: 'packing-note.txt',
    mediaType: 'text/plain', bytes: bytes.length, sha256: sha256(bytes),
  }))).value
  assert.equal((await owner.put(upload.uploadUrl, bytes)).status(), 200)
  const current = (await owner.json(table.path + '/records/' + created.id)).record
  await owner.json('/api/v1/commands/record.patch', command({
    ref: current.ref, changes: {[fields['Packing note'].id]: [{fileId: upload.file.id}]},
  }, [{ref: current.ref, version: current.version}]))
}

const browser = await chromium.launch()
try {
  const publicPage = await browser.newPage()
  await publicPage.goto(origin.origin)
  await expect(publicPage.getByText('Kettle & Crumb', {exact: true}).first()).toBeVisible()
  await expect(publicPage.getByRole('link', {name: 'Sign in', exact: true})).toBeVisible()
  assert.equal(await publicPage.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--rer-accent').trim()), '#efaa68')
  const exchange = await publicPage.request.post(new URL('/__dev/key', origin).href, {data: {key: devKey}, maxRedirects: 0})
  assert.equal(exchange.status(), 204, 'The local browser passes the dev gate without an operator session')
  await publicPage.getByRole('link', {name: 'Sign in', exact: true}).click()
  await expect(publicPage.getByRole('heading', {name: 'Sign in to Kettle & Crumb', exact: true})).toBeVisible()
  await publicPage.context().close()

  const owner = await session(browser, 'owner')
  const workspace = await owner.request.get('/api/workspace')
  assert.equal(workspace.status(), 200)
  const {name, timezone, currency} = (await workspace.json()).workspace
  assert.deepEqual({name, timezone, currency}, {name: 'Kettle & Crumb', timezone: 'Pacific/Auckland', currency: 'NZD'})
  if (mode === 'prepare') await prepare(owner)
  const table = await discover(owner)
  const {appId, entityId, path, fields} = table
  const rows = (await owner.json(path + '/query', {limit: 20})).items
  const row = rows.find(row => row.fields[fields.Order.id].value === orderName)
  assert.ok(row, 'Original order is present')
  const route = fields['Delivery run']
  const stage = fields['Dispatch stage']
  assert.equal(row.fields[route.id].value, route.options.find(option => option.label === 'North Shore').id)
  const awaiting = stage.options.find(option => option.label === 'Awaiting bake list')
  assert.ok(awaiting, 'Awaiting bake list is an available stage')
  assert.equal(row.fields[stage.id].value, awaiting.id)
  assert.equal(stage.defaultValue, awaiting.id)
  const file = row.fields[fields['Packing note'].id].value[0]
  const download = await owner.request.get('/api/v1/files/' + file.fileId + '/content')
  assert.equal(download.status(), 200)
  assert.equal(sha256(await download.body()), sha256(packingNote))
  const csv = await owner.post('/api/v1/records/export-csv', {appId, entityId, query: {fields: [fields.Order.id, route.id, stage.id]}}, 'text/csv')
  assert.equal(csv.status(), 200)
  const csvLines = (await csv.text()).split('\r\n')
  assert.equal(csvLines[0], '"Order","Delivery run","Dispatch stage"')
  assert.ok(csvLines.includes('"Kōwhai Café morning order","North Shore","Awaiting bake list"'))

  const member = await session(browser, 'member')
  const collaborators = '/api/v1/records/bases/' + appId + '/collaborators'
  const teammate = (await owner.json(collaborators)).items.find(person => person.email === 'member@dev.localhost')
  assert.ok(teammate, 'The local teammate is an active operator')
  const memberApps = async () => (await member.json('/api/v1/apps')).items
  if (mode === 'verify') {
    assert.equal(teammate.role, 'read-only', 'In-place upgrade preserved the read-only role')
  } else {
    assert.ok(!(await memberApps()).some(app => app.id === appId), 'Base is private before the grant')
    assert.equal((await member.request.get(path)).status(), 404, 'A direct table read conceals the private table before the grant')
    assert.equal(teammate.role, null, 'The owner sees no active base role before granting access')
    await owner.json(collaborators, {
      commandId: id(), principalId: teammate.id, role: 'read-only', version: teammate.version,
    })
  }
  const apps = await memberApps()
  assert.ok(apps.some(app => app.id === appId), 'Teammate sees dispatch')
  assert.ok(!apps.some(app => app.name === 'Bakery office'), 'Teammate cannot discover the office base')
  assert.equal((await member.post('/api/v1/commands/record.create', createOrder(table, {
    [fields.Order.id]: 'Unauthorized order', [route.id]: route.options[0].id,
  }))).status(), 403, 'Read-only teammate cannot create orders')
  assert.equal((await member.post('/api/v1/commands/export.start', {
    scope: 'installation', format: 'archive',
  })).status(), 403, 'Teammate cannot take a whole-installation archive')

  const page = await member.context.newPage()
  await page.goto(new URL('/app/records/' + appId + '/' + entityId, origin).href)
  await expect(page.locator('.operator-rail .brand-lockup-word')).toHaveText('Kettle & Crumb')
  assert.equal(await page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--lime').trim()), '#efaa68')
  await expect(page.getByText('North Shore', {exact: true}).first()).toBeVisible({timeout: 45000})
  await page.keyboard.press('Control+f')
  const find = page.getByLabel('Find in visible fields')
  await find.fill('North Shore')
  await find.press('Enter')
  await expect(page.getByRole('status').filter({hasText: '1 of 1 matching cells'})).toBeVisible({timeout: 45000})
  await expect(page.getByRole('button', {name: 'New record', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Table tools', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Import CSV', exact: true})).toHaveCount(0)

  if (mode !== 'prepare') {
    const created = (await owner.json('/api/v1/commands/record.create', createOrder(table, {
      [fields.Order.id]: 'Readback rehearsal order', [route.id]: route.options[0].id,
    }))).value
    assert.equal(created.fields[stage.id].value, stage.defaultValue, 'The default applies to a new order')
  }

  console.log('PASS ' + mode + ' — order, file checksum, default, CSV, browser search and teammate authority')
} finally {
  await browser.close()
}
