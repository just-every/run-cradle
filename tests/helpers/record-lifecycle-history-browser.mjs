import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../../src/core/shared/ids.ts'
import { RECORD_SCHEMA_ENTITY_ID } from '../../src/domains/records/contracts.ts'
import { newField } from '../../src/ui/records/schema/templates.ts'
import { recordsBrowserRuntime } from './records-browser-runtime.mjs'
import { recordsBrowserWidths } from './records-browser-widths.mjs'
import { browserCall, liveCommand } from './records-live-fixture.mjs'
import { tableAction } from './records-table-tools.mjs'

const entityPath = (appId, entityId) => `/api/v1/apps/${appId}/entities/${entityId}`
const recordPath = ref => `${entityPath(ref.appId, ref.entityId)}/records/${ref.recordId}`
const recordLink = ref => `/app/records/${ref.appId}/${ref.entityId}/${ref.recordId}`
const button = (page, name) => page.getByRole('button', { name, exact: true })
const link = (page, name) => page.getByRole('link', { name, exact: true })

async function contextWithCookie(browser, origin, cookie, viewport) {
  const context = await browser.newContext({ viewport })
  const separator = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }])
  return context
}

async function fixture(owner, runtime, width) {
  const appId = createUlid(), orders = createUlid(), vendors = createUlid()
  const orderName = newField('Order'), notes = newField('Notes'), vendorName = newField('Vendor')
  const vendorField = {
    ...newField('Supplier', 'relation'), relation: { ownerAppId: appId, entityId: vendors, cardinality: 'one', onDelete: 'restrict' },
  }
  const preview = await browserCall(owner, '/api/v1/records/schema-preview', {
    appId, name: `Order history ${width}`, tables: [
      { id: orders, label: 'Orders', fields: [orderName, notes, vendorField] },
      { id: vendors, label: 'Vendors', fields: [vendorName] },
    ],
  })
  await browserCall(owner, '/api/v1/commands/release.adopt', liveCommand({ kind: 'manual_schema', previewId: preview.id }))

  async function create(page, entityId, values) {
    const schema = await browserCall(page, entityPath(appId, entityId))
    const expected = [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId }, version: schema.version }]
    return (await browserCall(page, '/api/v1/commands/record.create', liveCommand({ appId, entityId, values }, expected))).value
  }

  const baseOperator = createUlid(), email = `orders-editor-${width}@example.test`
  await runtime.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member','active',?)").bind(baseOperator, email, 'Order editor', Date.now()).run()
  const { principal_id: peer } = await runtime.db.prepare('SELECT principal_id FROM cradle_base_operators WHERE base_id=?').bind(baseOperator).first()
  const collaborators = `/api/v1/records/bases/${appId}/collaborators`
  const candidate = (await browserCall(owner, collaborators)).items.find(person => person.id === peer)
  await browserCall(owner, collaborators, { commandId: createUlid(), principalId: peer, role: 'editor', destructive: false, version: candidate.version })
  const { cookie } = await runtime.signIn(peer)
  const vendor = await create(owner, vendors, { [vendorName.id]: 'North Supply' })
  return { appId, path: `/app/records/${appId}/${orders}`, notes, vendorField, vendor, cookie }
}

async function committed(page, action, perform, status = 200) {
  const pending = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/commands/${action}`))
  await perform()
  const response = await pending, body = await response.json()
  assert.equal(response.status(), status, JSON.stringify(body))
  if (status !== 200) {
    assert.equal(body.error.code, 'version_conflict')
    return body.error
  }
  assert.equal(body.data.state, 'committed')
  const commandId = response.request().postDataJSON().commandId
  assert.equal(body.data.commandId, commandId)
  const state = await browserCall(page, `/api/v1/commands/${commandId}`)
  assert.equal(state.state, 'committed')
  assert.deepEqual(state.result, body.data.value)
  return body.data.value
}

async function lifecycleJourney(owner, peer, f) {
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  const shortcut = (redo = false) => owner.keyboard.press(`${modifier}+${redo ? 'Shift+' : ''}z`)
  const read = async ref => (await browserCall(peer, recordPath(ref))).record
  const history = ref => browserCall(peer, `/api/v1/history?appId=${ref.appId}&entityId=${ref.entityId}&recordId=${ref.recordId}`)
  const trash = () => browserCall(owner, `/api/v1/records/trash?appId=${f.appId}`)
  const recordToolbar = owner.getByRole('group', { name: 'Record editing', exact: true })
  async function createOrder(name) {
    await button(owner, 'New record').click()
    await owner.getByLabel('Order', { exact: true }).fill(name)
    await owner.getByRole('group', { name: 'Supplier', exact: true }).getByRole('radio', { name: 'North Supply' }).check()
    return committed(owner, 'record.create', () => button(owner, 'Save record').click())
  }

  const created = await createOrder('PO-412'), { ref } = created
  await expect(link(peer, 'PO-412')).toHaveAttribute('href', recordLink(ref))
  await expect(button(owner, 'New record')).toBeEnabled()
  const notesCell = owner.locator(`td[data-record-id="${created.id}"][data-field-id="${f.notes.id}"]`)
  await notesCell.dblclick()
  await owner.getByLabel('Edit Notes', { exact: true }).fill('Local draft')
  await committed(owner, 'record.patch', () => button(owner, 'Save cell').click())
  await expect(notesCell).toHaveText('Local draft')
  await committed(owner, 'record.patch', () => shortcut())
  await expect(notesCell).not.toHaveText('Local draft')
  assert.equal((await read(ref)).fields[f.notes.id].value, null)
  await committed(owner, 'record.delete', () => shortcut())
  await expect(link(peer, 'PO-412')).toHaveCount(0)
  await browserCall(peer, recordPath(ref), undefined, 404)
  assert.ok((await trash()).items.some(item => item.id === created.id))

  await owner.reload()
  await committed(owner, 'record.restore', () => tableAction(owner, 'Redo'))
  await expect(link(peer, 'PO-412')).toHaveAttribute('href', recordLink(ref))
  const restored = await read(ref)
  assert.equal(restored.id, created.id)
  assert.equal(restored.createdAt, created.createdAt)
  assert.deepEqual(restored.fields[f.vendorField.id].value, f.vendor.ref)

  await link(owner, 'PO-412').click()
  await expect(link(owner, 'North Supply')).toHaveAttribute('href', recordLink(f.vendor.ref))
  await owner.locator('summary').filter({ hasText: /^Record actions$/ }).click()
  await button(owner, 'Delete record').click()
  await owner.getByRole('checkbox', { name: /I understand this record/ }).check()
  await committed(owner, 'record.delete', () => button(owner, 'Move to Trash').click())
  await expect(owner.getByRole('heading', { name: 'Record moved to Trash' })).toBeVisible()
  await browserCall(peer, recordPath(ref), undefined, 404)

  await committed(owner, 'record.restore', () => button(recordToolbar, 'Undo').click())
  await expect(owner.getByRole('heading', { name: 'PO-412' })).toBeVisible()
  await expect(link(owner, 'North Supply')).toHaveAttribute('href', recordLink(f.vendor.ref))
  assert.deepEqual((await read(ref)).fields, created.fields)

  await committed(owner, 'record.delete', () => shortcut(true))
  await expect(owner.getByRole('heading', { name: 'Record moved to Trash' })).toBeVisible()
  await browserCall(peer, recordPath(ref), undefined, 404)
  await committed(owner, 'record.restore', () => button(recordToolbar, 'Undo').click())
  const active = await read(ref)
  assert.deepEqual(active.fields, created.fields)
  await browserCall(peer, '/api/v1/commands/record.patch', liveCommand({ ref, changes: { [f.notes.id]: 'Carrier booked' } }, [{ ref, version: active.version }]))
  const edited = await read(ref)
  const deleteConflict = await committed(owner, 'record.delete', () => button(recordToolbar, 'Redo').click(), 409)
  assert.ok(deleteConflict.issues.some(issue => issue.fieldId === f.notes.id && issue.message.includes('Carrier booked')))
  await expect(owner.getByRole('alert').filter({ hasText: /Notes:.*Carrier booked/ })).toBeVisible()
  assert.deepEqual(await read(ref), edited)
  assert.deepEqual((await history(ref)).items.map(item => item.action).sort(), [
    'record.create', 'record.delete', 'record.delete', 'record.delete',
    'record.patch', 'record.patch', 'record.patch', 'record.restore', 'record.restore', 'record.restore',
  ])

  await owner.getByRole('link', { name: /Back to records/ }).first().click()
  const second = await createOrder('PO-413')
  await expect(link(peer, 'PO-413')).toBeVisible()
  await browserCall(peer, '/api/v1/commands/record.patch', liveCommand({ ref: second.ref, changes: { [f.notes.id]: 'Driver confirmed' } }, [{ ref: second.ref, version: second.version }]))
  const editedOrder = await read(second.ref)
  const createConflict = await committed(owner, 'record.delete', () => tableAction(owner, 'Undo'), 409)
  assert.ok(createConflict.issues.some(issue => issue.fieldId === f.notes.id && issue.message.includes('Driver confirmed')))
  await expect(owner.getByRole('alert').filter({ hasText: /Notes:.*Driver confirmed/ })).toBeVisible()
  assert.deepEqual(await read(second.ref), editedOrder)
  assert.ok(!(await trash()).items.some(item => item.id === second.id))
  assert.deepEqual((await history(second.ref)).items.map(item => item.action).sort(), ['record.create', 'record.patch'])
}

export async function recordLifecycleHistoryBrowserJourney() {
  const runtime = await recordsBrowserRuntime()
  let browser
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--no-sandbox'] })
    for (const width of recordsBrowserWidths()) {
      const viewport = { width, height: 900 }
      const ownerContext = await contextWithCookie(browser, runtime.origin, runtime.cookie, viewport)
      let peerContext
      try {
        const owner = await ownerContext.newPage()
        await owner.goto(runtime.origin + '/app/records')
        const f = await fixture(owner, runtime, width)
        peerContext = await contextWithCookie(browser, runtime.origin, f.cookie, viewport)
        const peer = await peerContext.newPage()
        await Promise.all([owner.goto(runtime.origin + f.path), peer.goto(runtime.origin + f.path)])
        await lifecycleJourney(owner, peer, f)
      } finally {
        await peerContext?.close()
        await ownerContext.close()
      }
    }
  } finally {
    await browser?.close()
    await runtime.close()
  }
}
