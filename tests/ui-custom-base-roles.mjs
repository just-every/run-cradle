import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { contract } from './contract.mjs'
import { createFixtureAuth } from './helpers/base-fixture-auth.mjs'
import { baseAction } from './helpers/records-base-menu.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { recordsBrowserWidths } from './helpers/records-browser-widths.mjs'
import { tableTools } from './helpers/records-table-tools.mjs'
import { createUlid } from '../src/core/shared/ids.ts'
import { newField } from '../src/ui/records/schema/templates.ts'

const roleName = 'Purchasing Clerk'
const clerkName = 'Priya Shah'

contract('PERM-001', 'A base owner creates, assigns and revokes a clerk’s table grants through the browser and HTTP', async () => {
  const runtime = await recordsBrowserRuntime()
  let browser
  try {
    const clerkId = createUlid()
    const now = Date.now()
    await runtime.db.batch([
      runtime.db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)')
        .bind(clerkId, now, now, clerkName, 'clerk@purchasing.example.test'),
      runtime.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)")
        .bind(clerkId, clerkId, now, now),
    ])
    const auth = await createFixtureAuth(runtime.db, {
      appOrigin: runtime.origin, sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development',
    }, clerkId)
    const { cookie: clerkCookie } = await auth.signIn(clerkId)
    browser = await chromium.launch({
      headless: true,
      args: ['--use-mock-keychain', '--password-store=basic', '--no-sandbox'],
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    })
    for (const width of recordsBrowserWidths()) {
      const owner = await signedInPage(browser, runtime.origin, runtime.cookie, width)
      const clerk = await signedInPage(browser, runtime.origin, clerkCookie, width)
      try {
        await exercise(runtime, owner, clerk, clerkCookie, clerkId)
      } finally {
        await Promise.all([owner.context().close(), clerk.context().close()])
      }
    }
  } finally {
    await browser?.close()
    await runtime.close()
  }
})

async function signedInPage(browser, origin, cookie, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } })
  const equals = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, equals), value: cookie.slice(equals + 1), url: origin }])
  return context.newPage()
}

function api(origin, cookie) {
  return async (path, method = 'GET', input, status = 200) => {
    const headers = { cookie, origin }
    if (method !== 'GET') {
      const csrf = await (await fetch(origin + '/auth/csrf', { headers: { cookie } })).json()
      headers['x-csrf-token'] = csrf.csrfToken
      headers['content-type'] = 'application/json'
    }
    const response = await fetch(origin + path, { method, headers, body: JSON.stringify(input) })
    const body = await response.json()
    assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(body)}`)
    return body.data
  }
}

function table(label, fieldLabel) {
  const field = newField(fieldLabel)
  return { id: createUlid(), label, primaryFieldId: field.id, fields: [field] }
}

async function adopt(owner, appId, name, tables) {
  const preview = await owner('/api/v1/records/schema-preview', 'POST', { appId, name, tables })
  const result = await owner('/api/v1/commands/release.adopt', 'POST', {
    commandId: createUlid(), expected: [], input: { kind: 'manual_schema', previewId: preview.id },
  })
  assert.equal(result.state, 'committed')
}

async function restrictPolicy(db, appId, principalId, update) {
  const row = await db.prepare(`SELECT p.id,p.rules_json FROM authority_memberships m
    JOIN authority_policies p ON p.id=m.policy_id AND p.app_id=m.app_id
    WHERE m.app_id=? AND m.principal_id=?`).bind(appId, principalId).first()
  const rules = JSON.parse(row.rules_json)
  await db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?')
    .bind(JSON.stringify(update(rules)), row.id).run()
}

async function browserPost(page, suffix, button, status = 200) {
  const pending = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(suffix))
  await button.click()
  const response = await pending
  const body = await response.json()
  assert.equal(response.status(), status, JSON.stringify(body))
  if (status === 200) {
    assert.equal(body.data.state, 'committed', JSON.stringify(body))
    return body.data.value
  }
}

async function exercise(runtime, owner, clerk, clerkCookie, clerkId) {
  const ownerApi = api(runtime.origin, runtime.cookie)
  const clerkApi = api(runtime.origin, clerkCookie)
  const appId = createUlid(), otherBaseId = createUlid()
  const orders = table('Orders', 'Order reference')
  const suppliers = table('Suppliers', 'Supplier name')
  const privateTerms = newField('Private terms')
  suppliers.fields.push(privateTerms)
  const expenses = table('Expenses', 'Expense')
  await adopt(ownerApi, appId, 'Purchasing', [orders, suppliers])
  await adopt(ownerApi, otherBaseId, 'Finance', [expenses])
  const roles = `/api/v1/records/bases/${appId}/custom-roles`
  const collaborators = `/api/v1/records/bases/${appId}/collaborators`
  const rest = `/api/v1/apps/${appId}/rest/entities`
  const orderRecords = `${rest}/${orders.id}/records`
  const supplierRecords = `${rest}/${suppliers.id}/records`
  const title = orders.primaryFieldId
  const saveInput = (entityId, permissions) => ({ commandId: createUlid(), name: roleName, version: 0, grants: [{ entityId, permissions }] })
  await ownerApi(roles, 'POST', saveInput(expenses.id, ['read']), 400)
  await ownerApi(roles, 'POST', saveInput(orders.id, ['update']), 400)
  const { owner_id: financeOwner } = await runtime.db.prepare('SELECT owner_id FROM manual_record_bases WHERE id=?')
    .bind(otherBaseId).first()
  await restrictPolicy(runtime.db, otherBaseId, financeOwner, rules => rules.map(rule => ({
    ...rule, actions: rule.actions.filter(action => action !== 'record.delete'),
  })))
  await ownerApi(`/api/v1/records/bases/${otherBaseId}/custom-roles`, 'POST', saveInput(expenses.id, ['read', 'delete']), 403)

  const supplier = (await ownerApi(supplierRecords, 'POST', {
    commandId: createUlid(), schemaVersion: 1, values: { [suppliers.primaryFieldId]: 'Mill Supply', [privateTerms.id]: 'Private supplier terms' },
  })).result.value.rows[0]
  const orderPage = `${runtime.origin}/app/records/${appId}/${orders.id}`
  await owner.goto(orderPage)
  await baseAction(owner, 'People')
  const editor = owner.getByRole('form', { name: 'Custom role permissions' })
  const orderGrants = editor.getByRole('group', { name: 'Orders', exact: true })
  await editor.getByLabel('Role name').fill(roleName)
  for (const permission of ['Read', 'Comment', 'Create', 'Update']) await orderGrants.getByLabel(permission, { exact: true }).check()
  await editor.getByRole('group', { name: 'Suppliers', exact: true }).getByLabel('Read', { exact: true }).check()
  const role = await browserPost(owner, '/custom-roles', editor.getByRole('button', { name: 'Create custom role' }))

  const member = owner.getByRole('form', { name: `Role for ${clerkName}` })
  await member.getByLabel('Base role').selectOption({ label: roleName })
  await browserPost(owner, '/collaborators', member.getByRole('button', { name: 'Add to this base' }))
  await ownerApi(`/api/v1/records/bases/${otherBaseId}/collaborators`, 'POST', {
    commandId: createUlid(), principalId: clerkId, role: 'custom', customRoleId: role.id, version: 0,
  }, 404)
  await clerkApi(roles, 'POST', saveInput(orders.id, ['read', 'delete']), 403)

  const supplierDetail = await clerkApi(`${supplierRecords}/${supplier.id}`)
  assert.equal(supplierDetail.fields[suppliers.primaryFieldId].value, 'Mill Supply')
  await clerkApi(supplierRecords, 'POST', {
    commandId: createUlid(), schemaVersion: 1, values: { [suppliers.primaryFieldId]: 'Unauthorized supplier' },
  }, 403)
  await clerkApi(`/api/v1/apps/${otherBaseId}/rest/entities/${expenses.id}`, 'GET', undefined, 403)

  const apiOrder = (await clerkApi(orderRecords, 'POST', {
    commandId: createUlid(), schemaVersion: 1, values: { [title]: 'API purchase order' },
  })).result.value.rows[0]
  const apiOrderPath = `${orderRecords}/${apiOrder.id}`
  const patched = (await clerkApi(apiOrderPath, 'PATCH', {
    commandId: createUlid(), version: apiOrder.version, changes: { [title]: 'API order approved' },
  })).result.value.rows[0]
  await clerkApi(apiOrderPath, 'DELETE', {
    commandId: createUlid(), version: patched.version, confirmation: apiOrder.id,
  }, 403)
  await clerkApi('/api/v1/records/export-csv', 'POST', { appId, entityId: orders.id, query: {} }, 403)
  await clerkApi('/api/v1/records/base-export', 'POST', { appId, format: 'json' }, 403)
  const exported = await ownerApi('/api/v1/records/base-export', 'POST', { appId, format: 'json' })
  assert.ok(!exported.content.includes(roleName))
  assert.ok(!exported.content.includes(clerkId))

  await clerk.goto(orderPage)
  await clerk.getByRole('link', { name: 'API order approved', exact: true }).waitFor()
  const tools = await tableTools(clerk)
  await browserPost(clerk, '/export-csv', tools.getByRole('button', { name: 'Export CSV' }), 403)
  await expect(tools.getByRole('alert')).toBeVisible()
  await tools.getByRole('button', { name: 'Close', exact: true }).click()
  await clerk.getByRole('button', { name: 'New record', exact: true }).click()
  await clerk.getByLabel('Order reference', { exact: true }).fill('Browser purchase order')
  const browserOrder = await browserPost(clerk, '/record.create', clerk.getByRole('button', { name: 'Save record' }))
  await clerk.getByRole('link', { name: 'Browser purchase order', exact: true }).click()
  await clerk.getByRole('button', { name: 'Edit record', exact: true }).click()
  await clerk.getByLabel('Order reference', { exact: true }).fill('Browser order approved')
  await browserPost(clerk, '/record.patch', clerk.getByRole('button', { name: 'Save record' }))
  await clerk.getByRole('heading', { name: 'Browser order approved', exact: true }).waitFor()
  await clerk.getByText('Record actions', { exact: true }).click()
  await expect(clerk.getByRole('button', { name: 'Delete record', exact: true })).toBeDisabled()
  await clerk.getByLabel('Add a comment', { exact: true }).fill('Ready for purchasing review.')
  const comment = await browserPost(clerk, '/comment.add', clerk.getByRole('button', { name: 'Post comment' }))
  await clerk.getByText('Ready for purchasing review.', { exact: true }).waitFor()

  const subject = { appId, entityId: orders.id, recordId: browserOrder.id }
  const thread = new URLSearchParams(subject)
  assert.ok((await clerkApi(`/api/v1/comments?${thread}`)).items.some(item => item.id === comment.id))
  const apiComment = await clerkApi('/api/v1/commands/comment.add', 'POST', {
    commandId: createUlid(), expected: [{ ref: patched.ref, version: patched.version }],
    input: { subject: patched.ref, body: 'Approved by API.', mentions: [] },
  })
  assert.equal(apiComment.state, 'committed')
  await clerk.getByRole('button', { name: 'Edit record', exact: true }).click()
  await clerk.getByLabel('Order reference', { exact: true }).fill('This update must be refused')

  await restrictPolicy(runtime.db, appId, clerkId, rules => rules.map(rule => rule.entityId === suppliers.id
    ? { ...rule, readableFields: rule.readableFields.filter(id => id !== privateTerms.id) } : rule))
  await expect(owner.getByLabel('Choose a custom role')).toHaveValue(role.id)
  await orderGrants.getByLabel('Update', { exact: true }).uncheck()
  const revised = await browserPost(owner, '/custom-roles', editor.getByRole('button', { name: 'Save custom role' }))
  assert.equal(revised.version, role.version + 1)
  await ownerApi(roles, 'POST', {
    commandId: createUlid(), id: role.id, version: role.version, name: role.name, grants: role.grants,
  }, 409)
  await browserPost(clerk, '/record.patch', clerk.getByRole('button', { name: 'Save record' }), 403)
  await clerkApi(apiOrderPath, 'PATCH', {
    commandId: createUlid(), version: patched.version, changes: { [title]: 'This API update must be refused' },
  }, 403)
  assert.equal((await clerkApi(`${orderRecords}/${browserOrder.id}`)).fields[title].value, 'Browser order approved')
  assert.equal((await clerkApi(apiOrderPath)).fields[title].value, 'API order approved')
  assert.ok(!JSON.stringify(await clerkApi(`${supplierRecords}/${supplier.id}`)).includes('Private supplier terms'))
  const after = await clerkApi(orderRecords, 'POST', {
    commandId: createUlid(), schemaVersion: 1, values: { [title]: 'Clerk can still create orders' },
  })
  assert.equal(after.result.state, 'committed')

  // Schema adoption must preserve explicit grants without giving the clerk new tables.
  const notes = newField('Receiving notes')
  const supplierNotes = newField('Supplier notes')
  const deliveries = table('Deliveries', 'Delivery number')
  await adopt(ownerApi, appId, 'Purchasing', [
    { ...orders, fields: [...orders.fields, notes] }, { ...suppliers, fields: [...suppliers.fields, supplierNotes] }, deliveries,
  ])
  const schemas = await clerkApi(`/api/v1/apps/${appId}/entities`)
  assert.deepEqual(new Set(schemas.items.map(schema => schema.id)), new Set([orders.id, suppliers.id]))
  assert.ok(schemas.items.find(schema => schema.id === orders.id).fields.some(field => field.id === notes.id))
  assert.deepEqual(schemas.items.find(schema => schema.id === suppliers.id).fields.map(field => field.id), [suppliers.primaryFieldId])
  const visibleSupplier = await clerkApi(`${supplierRecords}/${supplier.id}`)
  assert.ok(!JSON.stringify(visibleSupplier).includes('Private supplier terms'))
}
