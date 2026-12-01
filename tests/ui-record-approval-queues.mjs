import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium, expect} from '@playwright/test'
import {createUlid} from '../src/core/shared/ids.ts'
import {RECORD_SCHEMA_ENTITY_ID} from '../src/domains/records/contracts.ts'
import {newField} from '../src/ui/records/schema/templates.ts'
import {contract} from './contract.mjs'
import {createFixtureAuth} from './helpers/base-fixture-auth.mjs'
import {recordsBrowserRuntime} from './helpers/records-browser-runtime.mjs'

const queueName = 'Pending requests assigned to me'
const outcomes = ['Approve', 'Reject', 'Request changes']
const statusLabels = ['Approved', 'Rejected', 'Changes requested']
const command = (input, expected = []) => ({commandId: createUlid(), input, expected})

contract('IFACE-002', 'A creator configures a viewer queue and an approver resolves ten requests with comments, audit and automation', async () => {
  const h = await recordsBrowserRuntime(0, {automaticQueues: true})
  let browser
  try {
    const owner = request(h, h.cookie)
    const appId = createUlid(), entityId = createUlid()
    const title = newField('Request'), status = newField('Status', 'select'), approver = newField('Approver', 'person')
    const details = newField('Details'), checked = newField('Automation result')
    status.required = true
    status.options = ['Pending', ...statusLabels].map(label => ({id: createUlid(), label}))
    const table = `/api/v1/apps/${appId}/entities/${entityId}`
    const queuePath = `${table}/approval-queues`
    const tablePage = `${h.origin}/app/records/${appId}/${entityId}`
    const preview = await owner('/api/v1/records/schema-preview', {
      appId, name: 'Purchasing approvals', tables: [{
        id: entityId, label: 'Requests', primaryFieldId: title.id, fields: [title, status, approver, details, checked],
      }],
    })
    await owner('/api/v1/commands/release.adopt', command({kind: 'manual_schema', previewId: preview.id}))
    const schema = await owner(table)
    const schemaRevision = {ref: {appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId}, version: schema.version}
    const creator = await addMember(h, owner, appId, 'Avery Creator', 'creator')
    const reviewer = await addMember(h, owner, appId, 'Sam Reviewer', 'editor')
    const reader = await addMember(h, owner, appId, 'Taylor Reader', 'read-only')
    const reviewerCall = request(h, reviewer.cookie), readerCall = request(h, reader.cookie)
    const creatorCall = request(h, creator.cookie)

    const makeRequest = async (name, assignee, state = status.options[0]) => (await owner('/api/v1/commands/record.create', command({
      appId, entityId, values: {[title.id]: name, [status.id]: state.id, [approver.id]: assignee.id, [details.id]: `Details for ${name}`},
    }, [schemaRevision]))).value
    browser = await chromium.launch({
      headless: true, args: ['--use-mock-keychain', '--password-store=basic'],
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {}),
    })
    const ownerPage = await pageFor(browser, h, h.cookie, {width: 1440, height: 950})
    await ownerPage.goto(tablePage)
    await ownerPage.getByRole('button', {name: 'New record', exact: true}).click()
    await ownerPage.getByLabel('Request', {exact: true}).fill('Request 1')
    await ownerPage.getByLabel('Status *', {exact: true}).selectOption({label: 'Pending'})
    await ownerPage.getByLabel('Approver', {exact: true}).selectOption({label: 'Sam Reviewer'})
    await ownerPage.getByLabel('Details', {exact: true}).fill('Details for Request 1')
    const first = await clickCommand(ownerPage, ownerPage.getByRole('button', {name: 'Save record', exact: true}), 'record.create')
    const records = [first.value]
    for (let number = 2; number <= 10; number++) records.push(await makeRequest(`Request ${number}`, reviewer))
    const otherViewer = await makeRequest('Taylor’s request', reader)
    const completedRequest = await makeRequest('Already decided', reviewer, status.options[1])

    const automation = (await owner('/api/user-automations', {
      commandId: createUlid(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
      definition: {
        name: 'Record decision received', appId, entityId, event: 'updated', enabled: true,
        trigger: {kind: 'fields_updated', fieldIds: [status.id]},
        actions: [{kind: 'update', fieldId: checked.id, value: 'Processed by automation'}],
      },
    }, 201)).result.value

    const creatorPage = await pageFor(browser, h, creator.cookie, {width: 1440, height: 950})
    await creatorPage.goto(tablePage)
    await creatorPage.getByRole('link', {name: 'Approvals', exact: true}).click()
    await creatorPage.getByRole('button', {name: 'New approval queue'}).click()
    await creatorPage.getByLabel('Queue name').fill(queueName)
    await creatorPage.getByLabel('Match field').selectOption({label: 'Status'})
    await creatorPage.getByLabel('Matches value').selectOption({label: 'Pending'})
    await creatorPage.getByLabel('Assigned to the current viewer').selectOption({label: 'Approver'})
    await creatorPage.getByRole('group', {name: 'Record details'}).getByLabel('Automation result').uncheck()
    await creatorPage.getByRole('button', {name: 'Add custom action'}).click()
    await creatorPage.getByRole('group', {name: 'Custom action'}).getByLabel('Action label').fill(outcomes[2])
    for (const [index, label] of outcomes.entries()) {
      const action = creatorPage.getByRole('group', {name: label, exact: true})
      await action.getByLabel('Field to update').selectOption({label: 'Status'})
      await action.getByRole('button', {name: 'Add field update'}).click()
      await action.getByLabel('New Status').selectOption({label: statusLabels[index]})
      await action.getByLabel('Comment to post').fill(commentFor(label))
    }
    const initial = await clickCommand(creatorPage, creatorPage.getByRole('button', {name: 'Save approval queue'}), 'approval-queue.save')
    await creatorPage.getByRole('button', {name: 'Edit queue'}).click()
    await expect(creatorPage.getByLabel('Queue name')).toHaveValue(queueName)
    await creatorPage.getByLabel('Queue name').fill('My pending requests')
    const saved = await clickCommand(creatorPage, creatorPage.getByRole('button', {name: 'Save approval queue'}), 'approval-queue.save')
    assert.deepEqual(saved.value, {id: initial.value.id, version: initial.value.version + 1})
    await expect(creatorPage.getByRole('combobox', {name: 'Queue', exact: true})).toHaveValue(saved.value.id)
    const {configuration} = (await creatorCall(queuePath)).items[0]
    const path = `${queuePath}/${saved.value.id}`, runPath = '/api/v1/commands/approval-queue.run'
    const approve = configuration.actions[0].id
    const invoke = (record, actionId = approve) => command({
      ref: record.ref, queueId: saved.value.id, queueVersion: saved.value.version, actionId,
    }, [{ref: record.ref, version: record.version}])

    await reviewerCall('/api/v1/commands/approval-queue.save', command({appId, entityId, definition: configuration}, [schemaRevision]), 403)
    assert.deepEqual((await reviewerCall(path)).items.map(row => row.id), records.map(record => record.id))
    assert.deepEqual((await readerCall(path)).items.map(row => row.id), [otherViewer.id])
    assert.equal((await reviewerCall(queuePath)).items[0].configuration, undefined)
    await reviewerCall(`${path}/records/${otherViewer.id}`, undefined, 404)
    await reviewerCall(`${path}/records/${completedRequest.id}`, undefined, 404)
    await reviewerCall(runPath, invoke(otherViewer), 404)
    await reviewerCall(runPath, invoke(records[0], createUlid()), 403)
    const stale = invoke(records[0])
    stale.input.queueVersion = initial.value.version
    await reviewerCall(runPath, stale, 409)
    const modified = invoke(records[0])
    modified.input.changes = {[details.id]: 'Unadvertised edit'}
    await reviewerCall(runPath, modified, 400)

    const privateApp = createUlid(), privateTable = createUlid(), privateTitle = newField('Private request')
    const privatePreview = await owner('/api/v1/records/schema-preview', {
      appId: privateApp, name: 'Private operations', tables: [{
        id: privateTable, label: 'Private requests', primaryFieldId: privateTitle.id,
        fields: [privateTitle, newField('Assignee', 'person')],
      }],
    })
    await owner('/api/v1/commands/release.adopt', command({kind: 'manual_schema', previewId: privatePreview.id}))
    const outsider = await addMember(h, owner, privateApp, 'Morgan Private', 'commenter')
    const privatePath = `/api/v1/apps/${privateApp}/entities/${privateTable}`
    await request(h, outsider.cookie)(queuePath, undefined, 403)
    await reviewerCall(privatePath + '/people', undefined, 403)
    await owner(privatePath + '/approval-queues/' + saved.value.id, undefined, 404)
    assert.ok(!(await reviewerCall(table + '/people')).items.some(person => person.id === outsider.id))

    const policy = await h.db.prepare(`SELECT p.id, p.rules_json FROM authority_memberships m
      JOIN authority_policies p ON p.id=m.policy_id WHERE m.app_id=? AND m.principal_id=?`)
      .bind(appId, reviewer.id).first()
    const restrictedRules = JSON.parse(policy.rules_json).map(rule => ({
      ...rule, actions: rule.actions.filter(action => action !== 'approval-queue.run'),
    }))
    const setRules = rules => h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?')
      .bind(rules, policy.id).run()
    await setRules(JSON.stringify(restrictedRules))
    assert.ok((await reviewerCall(`${path}/records/${records[0].id}`)).actions.every(action => !action.enabled))
    await reviewerCall(runPath, invoke(records[0]), 403)
    await reviewerCall('/api/v1/commands/record.patch', command({
      ref: completedRequest.ref, changes: {[details.id]: 'Ordinary grid edit'},
    }, [{ref: completedRequest.ref, version: completedRequest.version}]))
    const grantMigration = await readFile(new URL('../migrations/updates/9092_approval_queue_action_grant.sql', import.meta.url), 'utf8')
    assert.equal((await h.db.prepare(grantMigration).run()).meta.changes, 1)
    assert.equal((await h.db.prepare(grantMigration).run()).meta.changes, 0)

    const readerPage = await pageFor(browser, h, reader.cookie, {width: 390, height: 844})
    await readerPage.goto(tablePage + '?view=approvals')
    const readerDetail = readerPage.getByRole('region', {name: 'Request details'})
    await expect(readerDetail.getByRole('heading', {name: 'Taylor’s request'})).toBeVisible()
    await expect(readerDetail.getByText('Taylor Reader', {exact: true})).toBeVisible()
    await expect(readerDetail.getByRole('button', {name: 'Approve'})).toBeDisabled()
    await readerCall(runPath, invoke(otherViewer), 403)
    assert.equal((await owner(`${table}/records/${otherViewer.id}`)).record.version, otherViewer.version)
    assert.deepEqual((await owner('/api/v1/comments?' + new URLSearchParams(otherViewer.ref))).items, [])
    const refusedAudit = (await owner('/api/v1/history?' + new URLSearchParams(otherViewer.ref))).items
    assert.equal(refusedAudit.filter(item => item.action === 'approval-queue.run').length, 0)

    const reviewerPage = await pageFor(browser, h, reviewer.cookie, {width: 1440, height: 950})
    await reviewerPage.goto(tablePage + '?view=approvals')
    const review = reviewerPage.getByRole('region', {name: 'Request details'})
    for (const [index, record] of records.entries()) {
      const name = `Request ${index + 1}`, option = index % outcomes.length
      await expect(review.getByRole('heading', {name, exact: true})).toBeVisible()
      await expect(review.getByText(`Details for ${name}`, {exact: true})).toBeVisible()
      await expect(review.getByText('Automation result', {exact: true})).toHaveCount(0)
      const result = await clickCommand(reviewerPage, review.getByRole('button', {name: outcomes[option], exact: true}), 'approval-queue.run')
      assert.deepEqual(result.value, {ref: record.ref, version: record.version + 1})
      if (index === 0) {
        const replay = await reviewerCall(runPath, {...invoke(record), commandId: result.commandId})
        assert.deepEqual(replay.value, result.value)
      }
      const query = new URLSearchParams(record.ref)
      const [history, comments] = await Promise.all([
        owner('/api/v1/history?' + query), owner('/api/v1/comments?' + query),
      ])
      const entries = history.items.filter(item => item.commandId === result.commandId)
      assert.deepEqual(entries.map(item => item.action).sort(), ['approval-queue.run', 'comment.add', 'record.patch'])
      assert.ok(entries.every(item => item.actor.id === reviewer.id))
      const [change] = entries.find(item => item.action === 'record.patch').changes
      assert.equal(change.fieldId, status.id)
      assert.equal(change.before.value, status.options[0].id)
      assert.equal(change.after.value, status.options[option + 1].id)
      assert.deepEqual(comments.items.map(item => item.body), [commentFor(outcomes[option])])
    }
    await expect(reviewerPage.getByRole('heading', {name: 'No requests in this queue'})).toBeVisible()
    const readRuns = async () => (await owner(`/api/user-automations/${automation.id}/runs`)).runs
    await expect.poll(async () => (await readRuns()).filter(run => run.state === 'Complete').length, {timeout: 30000}).toBe(10)
    const runs = await readRuns()
    assert.deepEqual(runs.map(run => run.recordId).sort(), records.map(record => record.id).sort())
    assert.ok(runs.every(run => run.state === 'Complete'))
    for (const record of records) {
      const detail = await owner(`${table}/records/${record.id}`)
      assert.equal(detail.record.fields[checked.id].value, 'Processed by automation')
    }
  } finally {
    await browser?.close()
    await h.close()
  }
})

function commentFor(action) { return `Decision recorded by the approval queue: ${action}.` }

function request(h, cookie) {
  return async (path, input, expected = 200) => {
    const headers = {cookie, origin: h.origin, 'content-type': 'application/json'}
    if (input !== undefined) {
      const response = await fetch(h.origin + '/auth/csrf', {headers: {cookie}})
      headers['x-csrf-token'] = (await response.json()).csrfToken
    }
    const response = await fetch(h.origin + path, {
      method: input === undefined ? 'GET' : 'POST', headers, body: input === undefined ? undefined : JSON.stringify(input),
      signal: AbortSignal.timeout(30000),
    })
    const body = await response.json()
    assert.equal(response.status, expected, `${path}: ${body.error?.code ?? ''} ${body.error?.message ?? ''}`)
    return body.data ?? body.error
  }
}

async function addMember(h, owner, appId, name, role) {
  const id = createUlid(), now = Date.now(), email = `${role}@approvals.example.test`
  await h.db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)').bind(id, now, now, name, email).run()
  await h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)")
    .bind(id, id, now, now).run()
  const auth = await createFixtureAuth(h.db, {
    appOrigin: h.origin, sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development',
  }, id)
  const {cookie} = await auth.signIn(id)
  await owner(`/api/v1/records/bases/${appId}/collaborators`, {
    commandId: createUlid(), principalId: id, role, destructive: false, version: 0,
  })
  return {id, cookie}
}

async function pageFor(browser, h, cookie, viewport) {
  const context = await browser.newContext({viewport})
  const split = cookie.indexOf('=')
  await context.addCookies([{name: cookie.slice(0, split), value: cookie.slice(split + 1), url: h.origin}])
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  return page
}

async function clickCommand(page, button, action) {
  const response = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/commands/' + action))
  await button.click()
  const result = await response
  const body = await result.json()
  assert.equal(result.status(), 200, `${action}: ${body.error?.code ?? ''} ${body.error?.message ?? ''}`)
  assert.equal(body.data.state, 'committed')
  return body.data
}
