import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { LAUNCH_APP_ID } from '../src/apps/launch/contracts.ts'
import { createUlid } from '../src/core/shared/ids.ts'
import { accessPreviewPath } from '../src/domains/authority/access-preview.ts'
import { baseHttpSession } from './helpers/base-http-session.mjs'
import { browserCookies } from './helpers/session-cookies.mjs'
import { userAutomationRuntime } from './helpers/user-automation-runtime.mjs'

async function seedMember(h) {
  const baseId = createUlid(), name = 'Morgan Reed', email = 'preview-member@example.test'
  await h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member','active',?)")
    .bind(baseId, email, name, Date.now()).run()
  const { principal_id: id } = await h.db.prepare('SELECT principal_id FROM cradle_base_operators WHERE base_id=?').bind(baseId).first()
  await h.request(`/api/v1/records/bases/${h.appId}/collaborators`, {
    method: 'POST', body: { commandId: createUlid(), principalId: id, role: 'read-only', version: 0 },
  })
  // Seed the member's saved policy to exercise a change that gains and loses
  // records at the same time, with a field change on the overlap.
  const policy = await h.db.prepare('SELECT p.id,p.rules_json FROM authority_policies p JOIN authority_memberships m ON m.policy_id=p.id WHERE m.app_id=? AND m.principal_id=?')
    .bind(h.appId, id).first()
  const rules = JSON.parse(policy.rules_json)
  const rule = rules.find(value => value.entityId === h.entityId)
  // Each live scope fits D1's binding limit. Evaluating the two scopes together
  // must also work when both use this saved filter.
  rule.rows = { kind: 'all', conditions: Array.from({ length: 50 }, () => (
    { kind: 'condition', fieldId: h.statusId, op: 'contains', value: 'Live' }
  )) }
  rule.readableFields = [h.nameId, h.phoneId]
  await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules), policy.id).run()
  return { id, name, email, ...await baseHttpSession(h.origin, email) }
}

async function review(page, responsePath) {
  const response = page.waitForResponse(value => value.url().endsWith(responsePath) && value.request().method() === 'POST')
  await page.getByRole('button', { name: 'Preview access changes', exact: true }).click()
  const preview = await response
  assert.equal(preview.status(), 200, await preview.text())
  await expect(page.getByRole('heading', { name: 'Access changes', exact: true })).toBeVisible()
  return preview.request().postDataJSON()
}

test('[PERM-004] owner sees exact draft row and field changes while the member keeps live access', async () => {
  const h = await userAutomationRuntime(0)
  let browser
  try {
    const member = await seedMember(h)
    const fixtures = [
      ['Cedar', 'Live only'], ['Maple', 'Draft only'], ['Birch', 'Live and Draft'], ['Spruce', 'Outside'],
    ]
    const records = new Map()
    for (const [name, status] of fixtures) {
      const { record } = await h.create(name, undefined, '+61412345678')
      await h.patch(record, { [h.statusId]: status })
      records.set(name, record.ref.recordId)
    }
    const snapshots = () => Promise.all(['authority_policies', 'authority_memberships', 'authority_policy_previews'].map(async table =>
      (await h.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results,
    ))
    const before = await snapshots()
    browser = await chromium.launch({
      headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
    })
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const memberContext = await browser.newContext()
    await ownerContext.addCookies(browserCookies(h.cookie, h.origin))
    await memberContext.addCookies(browserCookies(member.cookie, h.origin))

    const readLive = async () => {
      const result = []
      for (const [name, id] of records) {
        const response = await memberContext.request.get(`${h.origin}/api/v1/apps/${h.appId}/entities/${h.entityId}/records/${id}`)
        result.push([name, response.status(), await response.json()])
      }
      return result
    }
    const liveBefore = await readLive()
    assert.deepEqual(liveBefore.map(([name, status]) => [name, status]), [['Cedar', 200], ['Maple', 404], ['Birch', 200], ['Spruce', 404]])
    for (const [name, status, payload] of liveBefore) {
      if (status !== 200) continue
      assert.equal(payload.data.record.fields[h.nameId].value, name)
      assert.equal(payload.data.record.fields[h.phoneId].state, 'value')
      assert.equal(payload.data.record.fields[h.statusId]?.value, undefined)
    }

    const page = await ownerContext.newPage()
    await page.goto(h.origin + '/app/settings')
    await page.locator('summary').getByText('People and authority', { exact: true }).click()
    await page.getByLabel('Application', { exact: true }).selectOption(h.appId)
    await page.locator('summary').getByText('Preview access as a member', { exact: true }).click()
    await page.getByLabel('Preview as', { exact: true }).selectOption(member.id)
    await page.getByLabel('Table', { exact: true }).selectOption(h.entityId)
    await review(page, accessPreviewPath)
    await expect(page.getByRole('region', { name: 'Access changes', exact: true }).getByRole('status'))
      .toContainText('No records would change access.')
    await page.getByLabel('Rows in this rule', { exact: true }).selectOption('condition')
    await page.getByLabel('Filter field', { exact: true }).selectOption(h.statusId)
    await page.getByLabel('Filter operator', { exact: true }).selectOption('contains')
    await page.getByLabel('Filter value', { exact: true }).fill('Draft')
    await page.getByRole('checkbox', { name: 'Status', exact: true }).check()
    await page.getByRole('checkbox', { name: 'Phone', exact: true }).uncheck()
    const draft = await review(page, accessPreviewPath)
    const preview = page.getByRole('region', { name: 'Changed record access' })
    const diff = await preview.locator('tbody tr').evaluateAll(rows => rows.map(row => Array.from(row.cells, cell => cell.textContent.trim())))
    assert.deepEqual(diff.sort(), [
      ['Birch', 'Retained', 'Status', 'Phone'],
      ['Cedar', 'Lost', 'None', 'Name, Phone'],
      ['Maple', 'Gained', 'Name, Status', 'None'],
    ])
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'The preview scrolls within Settings at 390px')

    await page.getByLabel('Preview as', { exact: true }).selectOption('read-only')
    await page.getByLabel('Rows in this rule', { exact: true }).selectOption('none')
    await review(page, accessPreviewPath)
    assert.deepEqual((await preview.locator('tbody tr td:first-of-type').allTextContents()).sort(), Array(4).fill('Lost'))

    const response = await memberContext.request.post(h.origin + accessPreviewPath, {
      data: draft, headers: { origin: h.origin, 'x-csrf-token': member.csrfToken },
    })
    assert.equal(response.status(), 403)
    assert.equal((await response.json()).error.code, 'forbidden')
    const options = await memberContext.request.get(`${h.origin}${accessPreviewPath}?appId=${h.appId}`)
    assert.equal(options.status(), 403)
    const memberRules = new URLSearchParams({ appId: h.appId, entityId: h.entityId, target: member.id })
    assert.equal((await memberContext.request.get(`${h.origin}${accessPreviewPath}/rules?${memberRules}`)).status(), 403)

    const launchOptions = (await h.request(`${accessPreviewPath}?appId=${LAUNCH_APP_ID}`)).data
    assert.ok(launchOptions.tables.length, 'The owner can preview a source-owned base')
    assert.equal(launchOptions.people.some(person => person.id === member.id), false)
    const otherBase = new URLSearchParams({ appId: LAUNCH_APP_ID, entityId: launchOptions.tables[0].id, target: member.id })
    await h.request(`${accessPreviewPath}/rules?${otherBase}`, { status: 404 })

    await page.goto(`${h.origin}/app/records/${h.appId}/${h.entityId}`)
    await page.getByRole('button', { name: /^Base ▾/ }).click()
    await page.getByRole('button', { name: 'People', exact: true }).click()
    await page.locator('summary').getByText('Preview access as a member', { exact: true }).click()
    await expect(page.getByLabel('Preview as', { exact: true })).toContainText(member.name)

    const memberPage = await memberContext.newPage()
    const memberDocument = await memberPage.goto(`${h.origin}/app/records/${h.appId}/${h.entityId}`)
    assert.equal(memberDocument.status(), 200)
    await memberPage.getByRole('button', { name: /^Base ▾/ }).click()
    await expect(memberPage.getByRole('dialog', { name: 'Base', exact: true })).toBeVisible()
    await expect(memberPage.getByRole('button', { name: 'People', exact: true })).toHaveCount(0)

    const liveAfter = await readLive()
    assert.deepEqual(liveAfter.map(([name, status, body]) => [name, status, body.data?.record ?? body.error?.code]),
      liveBefore.map(([name, status, body]) => [name, status, body.data?.record ?? body.error?.code]))
    assert.deepEqual(await snapshots(), before)
  } finally {
    await browser?.close()
    await h.close()
  }
})

test('[PERM-004] empty tables report field permissions and preview pages refuse stale records and drafts', async () => {
  const h = await userAutomationRuntime(0)
  let browser
  try {
    browser = await chromium.launch({
      headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
    })
    const context = await browser.newContext()
    await context.addCookies(browserCookies(h.cookie, h.origin))
    const page = await context.newPage()
    await page.goto(h.origin + '/app/settings')
    await page.locator('summary').getByText('People and authority', { exact: true }).click()
    await page.getByLabel('Application', { exact: true }).selectOption(h.appId)
    await page.locator('summary').getByText('Preview access as a member', { exact: true }).click()
    await page.getByLabel('Preview as', { exact: true }).selectOption('read-only')
    await page.getByLabel('Table', { exact: true }).selectOption(h.entityId)
    await page.getByRole('checkbox', { name: 'Phone', exact: true }).uncheck()
    const input = await review(page, accessPreviewPath)
    const changes = page.getByRole('region', { name: 'Access changes', exact: true })
    await expect(changes.getByRole('status')).toContainText('No records would change access.')
    await expect(changes.locator('dt').filter({ hasText: 'Field permissions lost' }).locator('+ dd')).toHaveText('Phone')

    const descriptor = (await h.descriptors()).get(h.appId, h.entityId)
    const sql = `INSERT INTO "${descriptor.table.tableId}" (id,version,created_at,updated_at,lifecycle,schema_version,"${descriptor.fields.get(h.nameId).column}") VALUES (?,1,?,?,'active',?,?)`
    const now = new Date().toISOString()
    const ids = Array.from({ length: 102 }, () => createUlid()).sort()
    await h.db.batch(ids.map((id, index) => h.db.prepare(sql).bind(id, now, now, descriptor.schema.version, `Record ${index}`)))

    const call = (body, status = 200) => h.request(accessPreviewPath, { method: 'POST', body, status })
    const first = (await call(input)).data
    assert.deepEqual(first.rows.map(row => row.id), ids.slice(0, 100))
    assert.ok(first.nextCursor)
    const next = { ...input, cursor: first.nextCursor }
    const second = (await call(next)).data
    assert.deepEqual(second.rows.map(row => row.id), ids.slice(100))
    assert.equal(second.nextCursor, null)
    const changed = await call({ ...next, draft: { ...input.draft, readableFieldIds: [h.nameId] } }, 409)
    assert.equal(changed.error.code, 'stale_cursor')

    await review(page, accessPreviewPath)
    await h.create('Committed between pages')
    const stale = await call(next, 409)
    assert.equal(stale.error.code, 'stale_cursor')
    await page.getByRole('button', { name: 'Show more changed records', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Run the preview again.')
    await expect(changes).toHaveCount(0)
  } finally {
    await browser?.close()
    await h.close()
  }
})
