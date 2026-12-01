import './helpers/typescript-loader.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../src/core/shared/ids.ts'
import { RECORD_SCHEMA_ENTITY_ID } from '../src/domains/records/contracts.ts'
import { contract } from './contract.mjs'
import { baseAction } from './helpers/records-base-menu.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'

const runAction = 'record.button-run'
const previewPath = '/api/v1/records/schema-preview'
const newField = (label, type = 'text', options) => ({ id: createUlid(), label, type, required: true, unique: false, ...(options ? { options } : {}) })

async function fixture(h, label) {
  const appId = createUlid(), entityId = createUlid(), otherId = createUlid()
  const queued = { id: createUlid(), label: 'Queued' }, approved = { id: createUlid(), label: 'Approved' }
  const title = newField('Order'), status = newField('Status', 'select', [queued, approved]), otherTitle = newField('Item')
  const button = { id: createUlid(), label: 'Approve order', fieldId: status.id, value: approved.id, confirmation: true }
  const table = { id: entityId, label: 'Orders', primaryFieldId: title.id, fields: [title, status] }
  const draft = { appId, name: label, tables: [table, { id: otherId, label: 'Returns', fields: [otherTitle] }] }
  const entities = `/api/v1/apps/${appId}/entities`, base = `${entities}/${entityId}`
  const call = async (url, input, { cookie = h.cookie, status = 200 } = {}) => {
    const csrf = input === undefined ? null : (await (await fetch(h.origin + '/auth/csrf', { headers: { cookie } })).json()).csrfToken
    const response = await fetch(h.origin + url, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { cookie, origin: h.origin, ...(csrf ? { 'x-csrf-token': csrf, 'content-type': 'application/json' } : {}) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    })
    const body = await response.json()
    assert.equal(response.status, status, `${url} ${JSON.stringify(body)}`)
    return body.data
  }
  const command = (action, input, expected = [], opts, commandId = createUlid()) => call(`/api/v1/commands/${action}`, { commandId, expected, input }, opts)
  const adopt = async next => command('release.adopt', { kind: 'manual_schema', previewId: (await call(previewPath, next)).id })
  const schemas = async () => (await call(entities)).items
  const schemaRef = (id, version) => ({ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: id }, version })
  await adopt(draft)
  const create = async (id, values) => (await command('record.create', { appId, entityId: id, values }, [schemaRef(id, (await schemas()).find(schema => schema.id === id).version)])).value
  const row = await create(entityId, { [title.id]: 'Supplier order', [status.id]: queued.id })
  const other = await create(otherId, { [otherTitle.id]: 'Unrelated return' })
  const read = async record => (await call(`${entities}/${record.ref.entityId}/records/${record.id}`)).record
  const history = async record => (await call('/api/v1/history?' + new URLSearchParams(record.ref))).items
  const expected = async (record = row) => [schemaRef(record.ref.entityId, (await schemas()).find(schema => schema.id === record.ref.entityId).version), { ref: record.ref, version: record.version }]
  async function person(role) {
    const id = createUlid(), now = Date.now()
    await h.db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)').bind(id, now, now, role, `${id}@example.test`).run()
    await h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)").bind(id, id, now, now).run()
    await call(`/api/v1/records/bases/${appId}/collaborators`, { commandId: createUlid(), principalId: id, role, destructive: false, version: 0 })
    return { id, cookie: await h.signIn(id) }
  }
  async function restrict(person, change) {
    const policy = await h.db.prepare('SELECT p.id,p.rules_json FROM authority_policies p JOIN authority_memberships m ON m.policy_id=p.id WHERE m.app_id=? AND m.principal_id=?').bind(appId, person.id).first()
    const rules = JSON.parse(policy.rules_json).flatMap(rule => rule.entityId === entityId ? change(rule) : rule)
    await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules), policy.id).run()
  }
  return { appId, entityId, base, draft, table, row, other, title, status, approved, queued, button, call, command, adopt, schemas, expected, read, history, person, restrict }
}

contract('IFACE-004', 'The HTTP command sets only the configured value with row and schema fencing and one audit entry', async () => {
  const h = await recordsBrowserRuntime()
  try {
    const f = await fixture(h, 'API button orders')
    const updateDraft = buttons => ({ ...f.draft, tables: [{ ...f.table, recordButtons: buttons }, f.draft.tables[1]] })
    const editor = await f.person('editor')
    const readOnly = await f.person('read-only')
    const editorWithoutButtonGrant = rule => ({ ...rule, actions: rule.actions.filter(action => action !== runAction) })
    await f.restrict(editor, editorWithoutButtonGrant)
    await f.call(previewPath, updateDraft([f.button]), { cookie: editor.cookie, status: 403 })
    await f.call(previewPath, updateDraft([{ ...f.button, value: 'not an option' }]), { status: 400 })
    await f.call(previewPath, updateDraft([{ ...f.button, fieldId: f.draft.tables[1].fields[0].id }]), { status: 400 })
    await f.adopt(updateDraft([f.button]))
    const expected = await f.expected(), before = await f.history(f.row)
    const input = { ref: f.row.ref, buttonId: f.button.id, confirmed: true }
    assert.deepEqual((await f.read(f.row)).recordButtons, [{ id: f.button.id, label: f.button.label, confirmation: true, enabled: true }])
    assert.ok((await f.schemas()).every(schema => !('recordButtons' in schema)), 'Public schema reads omit the configuration')
    const discover = async cookie => (await f.call(`${f.base}/query`, { limit: 10 }, { cookie })).items[0].recordButtons
    assert.equal((await discover(editor.cookie))[0].enabled, false)
    const upgrade = await readFile(new URL('../migrations/updates/9091_record_button_grants.sql', import.meta.url), 'utf8')
    await h.db.exec(upgrade.replace(/^\s*--.*$/gm, '').replaceAll('\n', ' '))
    assert.equal((await discover(editor.cookie))[0].enabled, true, 'Upgrade enables existing editors')
    assert.equal((await discover(readOnly.cookie))[0].enabled, false, 'Upgrade leaves read-only roles disabled')
    await f.restrict(editor, rule => [
      editorWithoutButtonGrant(rule),
      { ...rule, id: createUlid(), purposes: [], actions: [runAction],
        rows: { kind: 'condition', fieldId: f.status.id, op: 'eq', value: f.queued.id } },
    ])
    assert.equal((await discover(editor.cookie))[0].enabled, true, 'The button rule permits queued rows')
    await f.command(runAction, { ...input, confirmed: false }, expected, { status: 400 })
    await f.command(runAction, { ...input, changes: { [f.title.id]: 'Forged' } }, expected, { status: 400 })
    await f.command(runAction, { ...input, ref: f.other.ref }, await f.expected(f.other), { status: 404 })
    await f.command(runAction, input, expected.slice(1), { status: 409 })
    await f.command(runAction, input, expected.slice(0, 1), { status: 400 })
    assert.equal((await f.read(f.row)).version, f.row.version)
    assert.deepEqual(await f.history(f.row), before)

    const commandId = createUlid()
    const result = (await f.command(runAction, input, expected, { cookie: editor.cookie }, commandId)).value
    assert.equal(result.version, f.row.version + 1)
    assert.equal(result.fields[f.status.id].value, f.approved.id)
    assert.equal(result.fields[f.title.id].value, 'Supplier order')
    assert.equal(result.recordButtons, undefined, 'Stored command results carry no cached button permissions')
    assert.equal((await f.read(f.other)).version, f.other.version)
    assert.equal((await f.command(runAction, input, expected, { cookie: editor.cookie }, commandId)).value.version, result.version)
    await f.command(runAction, input, expected, { status: 409 })
    assert.equal((await discover(editor.cookie))[0].enabled, false, 'The button rule now refuses the approved row')
    await f.command(runAction, input, await f.expected(result), { cookie: editor.cookie, status: 403 })
    const history = await f.history(f.row)
    assert.equal(history.length, before.length + 1)
    const entry = history.find(item => item.commandId === commandId)
    assert.equal(entry.action, 'record.patch')
    assert.equal(entry.actor.id, editor.id)
    assert.deepEqual(entry.changes.map(change => [change.fieldId, change.before.value, change.after.value]), [[f.status.id, f.queued.id, f.approved.id]])

    const reset = { ...f.button, id: createUlid(), label: 'Reset order', value: f.queued.id, confirmation: false }
    await f.adopt(updateDraft([f.button, reset]))
    const current = await f.expected(result)
    await f.command(runAction, input, [expected[0], current[1]], { status: 409 })
    await f.restrict(editor, editorWithoutButtonGrant)
    assert.ok((await discover(editor.cookie)).every(button => !button.enabled))
    await f.command(runAction, input, current, { cookie: editor.cookie, status: 403 })
    const resetRow = (await f.command(runAction, { ...input, buttonId: reset.id, confirmed: false }, current)).value
    assert.equal(resetRow.fields[f.status.id].value, f.queued.id)
    assert.equal(resetRow.version, result.version + 1)

    await f.restrict(editor, rule => ({ ...rule, readableFields: rule.readableFields.filter(id => id !== f.status.id) }))
    assert.equal(await discover(editor.cookie), undefined, 'A hidden target exposes no button label')
    await f.command(runAction, input, await f.expected(resetRow), { cookie: editor.cookie, status: 404 })
    const anotherBase = await fixture(h, 'Private base')
    await anotherBase.adopt({ ...anotherBase.draft, tables: [
      { ...anotherBase.table, recordButtons: [anotherBase.button] }, anotherBase.draft.tables[1],
    ] })
    const otherInput = { ref: anotherBase.row.ref, buttonId: anotherBase.button.id, confirmed: true }
    await anotherBase.call(`${anotherBase.base}/query`, { limit: 10 }, { cookie: editor.cookie, status: 403 })
    await anotherBase.command(runAction, otherInput, await anotherBase.expected(), { cookie: editor.cookie, status: 403 })
    assert.equal((await anotherBase.read(anotherBase.row)).version, anotherBase.row.version)
  } finally { await h.close() }
})

contract('IFACE-004', 'A creator adopts an action column and the grid confirms, cancels and honors field-write access', async () => {
  const h = await recordsBrowserRuntime()
  let browser
  try {
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
    for (const width of [1440, 390]) {
      const f = await fixture(h, `Browser button orders ${width}`)
      const creator = await f.person('creator'), editor = await f.person('editor')
      const context = await browser.newContext({ viewport: { width, height: 900 } })
      const signIn = cookie => context.addCookies([{ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: h.origin }])
      await signIn(creator.cookie)
      const page = await context.newPage()
      const path = `${h.origin}/app/records/${f.appId}/${f.entityId}`
      await page.goto(path)
      await baseAction(page, 'Edit fields')
      await page.getByRole('button', { name: 'Add button column', exact: true }).click()
      await page.getByLabel('Button label', { exact: true }).fill(f.button.label)
      await page.getByLabel('Field to update', { exact: true }).selectOption({ label: 'Status' })
      await page.getByLabel(/^Value to set/).selectOption({ label: 'Approved' })
      await expect(page.getByLabel('Require confirmation')).toBeChecked()
      await page.getByRole('button', { name: 'Preview schema changes', exact: true }).click()
      await expect(page.getByText('Add button column Approve order', { exact: true })).toBeVisible()
      await page.getByLabel('I reviewed the data changes and owner access.').check()
      await page.getByRole('button', { name: 'Adopt schema', exact: true }).click()
      await page.getByRole('link', { name: `Open ${f.draft.name}`, exact: true }).click()
      const button = page.getByRole('button', { name: f.button.label, exact: true })
      const dialog = page.getByRole('dialog', { name: `Confirm ${f.button.label}` })
      const order = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Supplier order', exact: true }) })
      await expect(page.getByRole('columnheader', { name: f.button.label, exact: true })).toBeVisible()
      const oldHistory = await f.history(f.row)
      let requests = 0
      page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/' + runAction)) requests++ })

      await button.press('Enter')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).not.toBeVisible()
      assert.equal(requests, 0)
      assert.equal((await f.read(f.row)).version, f.row.version)
      assert.deepEqual(await f.history(f.row), oldHistory)
      await button.click()
      const response = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/' + runAction))
      await dialog.getByRole('button', { name: 'Confirm update' }).click()
      assert.equal((await response).status(), 200)
      await expect(order.getByText('Approved', { exact: true })).toBeVisible()
      assert.equal(requests, 1)
      const updated = await f.read(f.row)
      assert.equal(updated.version, f.row.version + 1)
      assert.equal((await f.history(f.row)).length, oldHistory.length + 1)

      await f.restrict(editor, rule => ({ ...rule, writableFields: rule.writableFields.filter(id => id !== f.status.id) }))
      await signIn(editor.cookie)
      await page.goto(path)
      await expect(button).toBeDisabled()
      const definition = updated.recordButtons.find(item => item.label === f.button.label)
      await f.command(runAction, { ref: updated.ref, buttonId: definition.id, confirmed: true }, await f.expected(updated), { cookie: editor.cookie, status: 403 })
      assert.equal((await f.read(f.row)).version, updated.version)
      assert.equal((await f.history(f.row)).length, oldHistory.length + 1)

      if (width === 1440) {
        await signIn(creator.cookie)
        await page.goto(path)
        await button.click()
        const revised = { ...f.button, id: definition.id, label: 'Reopen order', value: f.queued.id, confirmation: false }
        await f.adopt({ ...f.draft, tables: [{ ...f.table, recordButtons: [revised] }, f.draft.tables[1]] })
        const reopen = page.getByRole('button', { name: revised.label, exact: true })
        await expect(page.getByRole('columnheader', { name: revised.label, exact: true })).toBeAttached()
        const stale = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/' + runAction))
        await dialog.getByRole('button', { name: 'Confirm update' }).click()
        assert.equal((await stale).status(), 409, 'A refresh cannot change the action already awaiting confirmation')
        assert.equal((await f.read(f.row)).version, updated.version)
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        const current = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/' + runAction))
        await reopen.click()
        assert.equal((await current).status(), 200, 'The refreshed button uses its own schema version')
        await expect(order.getByText('Queued', { exact: true })).toBeVisible()
        assert.equal((await f.history(f.row)).length, oldHistory.length + 2)
      }
      await context.close()
    }
  } finally { await browser?.close(); await h.close() }
})
