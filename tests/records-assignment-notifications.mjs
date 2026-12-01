import assert from 'node:assert/strict'
import {chromium, expect} from '@playwright/test'
import {baseAction} from './helpers/records-base-menu.mjs'
import {contract} from './contract.mjs'
import {recordsImportBrowserRuntime} from './helpers/records-import-browser-runtime.mjs'
import {baseHttpSession} from './helpers/base-http-session.mjs'
import {completeFirstRun} from './helpers/complete-first-run.mjs'
import {createUlid} from '../src/core/shared/ids.ts'
import {RECORD_SCHEMA_ENTITY_ID} from '../src/domains/records/contracts.ts'

const noticeTitle = 'You were assigned to a record'

contract('FIELD-004', 'committed assignments notify a reader once through the emitted Worker and captured mail', async () => {
 const h = await recordsImportBrowserRuntime()
 let browser
 try {
  const owner = await baseHttpSession(h.origin, 'import-owner@example.test')
  const call = (session, route, body) => fetch(h.origin + route, {
   redirect: 'manual', method: body === undefined ? 'GET' : 'POST',
   headers: {cookie: session.cookie, ...(body === undefined ? {} : {
    origin: h.origin, 'content-type': 'application/json', 'x-csrf-token': session.csrfToken,
   })},
   ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  })
  async function read(session, route, body, status = 200) {
   const response = await call(session, route, body)
   const result = await response.json()
   assert.equal(response.status, status, `${route}: ${JSON.stringify(result.error ?? {})}`)
   return result.data
  }
  async function invite(name, email) {
   await read(owner, '/auth/invite', {email, displayName: name, role: 'member'}, 202)
   const invite = (await h.mailMessages()).findLast(message =>
    message.personalizations.some(group => group.to.some(person => person.email === email)))
   const text = invite.content.find(part => part.type === 'text/plain').value
   const href = text.match(/https?:\/\/[^\s<>"']+/g).find(value => new URL(value).pathname === '/auth/confirm')
   const response = await fetch(h.origin + '/auth/confirm', {
    method: 'POST', redirect: 'manual', headers: {origin: h.origin, 'content-type': 'application/json'},
    body: JSON.stringify({token: new URL(href).searchParams.get('token')}),
   })
   assert.equal(response.status, 303)
   const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
   await completeFirstRun(h.origin, cookie)
   const id = (await h.db.prepare('SELECT id FROM operators WHERE email=?').bind(email).first()).id
   return {cookie, id, email}
  }
  const reader = await invite('Taylor Reader', 'assignment-reader@example.test')
  const outsider = await invite('Jordan Outsider', 'assignment-outsider@example.test')
  const ownerId = (await h.db.prepare("SELECT id FROM operators WHERE email='import-owner@example.test'").first()).id
  const appId = createUlid(), entityId = createUlid(), titleId = createUlid(), assigneeId = createUlid()
  const draft = {appId, name: 'Assignment workspace', tables: [{
   id: entityId, label: 'Tasks', primaryFieldId: titleId, fields: [
    {id: titleId, label: 'Title', type: 'text', required: true, unique: false},
    {id: assigneeId, label: 'Assignee', type: 'person', required: false, unique: false},
   ],
  }]}
  const envelope = (input, expected = []) => ({commandId: createUlid(), expected, input})
  const command = async (action, body) => (await read(owner, `/api/v1/commands/${action}`, body)).value
  async function adopt(schema) {
   const preview = await read(owner, '/api/v1/records/schema-preview', schema)
   await read(owner, '/api/v1/commands/release.adopt', envelope({kind: 'manual_schema', previewId: preview.id}))
  }
  const schemaPath = `/api/v1/records/bases/${appId}`
  const inbox = async session => (await read(session, '/api/v1/notifications')).items.filter(item => item.kind === 'record-assigned')
  const mail = async () => (await h.mailMessages()).filter(message => message.subject === noticeTitle)
  const wake = async () => {
   const worker = await h.runtime.getWorker()
   await worker.queue('cradle-work', [{id: createUlid(), timestamp: Date.now(), attempts: 1, body: {kind: 'cradle.channels.wake.v1'}}])
  }
  await h.db.prepare("UPDATE workspace_settings SET quiet_hours_start='00:00',quiet_hours_end='00:00',version=version+1").run()
  await adopt(draft)
  assert.equal((await read(owner, schemaPath)).tables[0].fields[1].notifyOnAssignment, true)
  await read(owner, schemaPath + '/collaborators', {commandId: createUlid(), principalId: reader.id, role: 'read-only', version: 0})

  let schemaVersion = 1
  const create = (title, person) => command('record.create', envelope({
   appId, entityId, values: {[titleId]: title, ...(person ? {[assigneeId]: person} : {})},
  }, [{ref: {appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId}, version: schemaVersion}]))
  const task = await create('Review the stock count')
  const assignment = envelope({ref: task.ref, changes: {[assigneeId]: reader.id}}, [{ref: task.ref, version: task.version}])
  const assigned = await command('record.patch', assignment)
  assert.equal(assigned.fields[assigneeId].value, reader.id)
  assert.equal((await command('record.patch', assignment)).version, assigned.version)
  // Removing and adding the same person back is a distinct event. Within the
  // unread window Channels folds it into the existing notice for this record.
  const cleared = await command('record.patch', envelope({ref: task.ref, changes: {[assigneeId]: null}},
   [{ref: task.ref, version: assigned.version}]))
  await command('record.patch', envelope({ref: task.ref, changes: {[assigneeId]: reader.id}},
   [{ref: task.ref, version: cleared.version}]))
  await wake()

  const notices = await inbox(reader)
  const href = `/app/records/${appId}/${entityId}/${task.id}`
  assert.equal(notices.length, 1)
  assert.equal(notices[0].version, 2)
  assert.equal(notices[0].title, noticeTitle)
  assert.match(notices[0].body, /Import owner.*Assignee.*Review the stock count/)
  assert.equal(notices[0].subject.href, href)
  const messages = await mail()
  assert.equal(messages.length, 1)
  assert.deepEqual(messages[0].personalizations.flatMap(group => group.to.map(person => person.email)), [reader.email])
  const text = messages[0].content.find(part => part.type === 'text/plain').value
  assert.match(text, /Import owner.*Assignee.*Review the stock count/)
  assert.ok(text.includes(h.origin + href))
  browser = await chromium.launch({
   headless: true,
   ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {}),
  })
  async function pageFor(session) {
   const page = await browser.newPage()
   await page.context().addCookies(session.cookie.split('; ').map(pair => ({
    name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1), url: h.origin,
   })))
   return page
  }
  const readerPage = await pageFor(reader)
  const emailedLink = text.match(/https?:\/\/[^\s<>"']+/g).find(value => value === h.origin + href)
  assert.equal((await readerPage.goto(emailedLink)).status(), 200)
  await expect(readerPage.getByRole('heading', {name: 'Review the stock count', exact: true})).toBeVisible()
  await readerPage.goto(h.origin + '/app/notifications')
  const inboxLink = readerPage.getByRole('link', {name: 'Related record', exact: true})
  await expect(inboxLink).toHaveAttribute('href', href)
  await inboxLink.click()
  await readerPage.waitForURL(h.origin + href)
  assert.ok((await inbox(reader))[0].readAt)

  const bulk = await command('record.bulk-preview', envelope({
   appId, entityId, selection: {ids: [task.id]}, change: {fieldId: assigneeId, value: reader.id},
  }))
  await command('record.bulk-commit', envelope({previewId: bulk.id, token: bulk.token}, bulk.expected))
  await create('Self-assigned task', ownerId)
  const privateTask = await create('Unavailable to this assignee', outsider.id)
  assert.equal(privateTask.fields[assigneeId].value, outsider.id)
  const quietHours = minutes => new Date(Date.now() + minutes * 60000).toISOString().slice(11, 16)
  await h.db.prepare('UPDATE workspace_settings SET quiet_hours_start=?,quiet_hours_end=?,version=version+1')
   .bind(quietHours(-2), quietHours(2)).run()
  const delayed = await create('Assignment before read access changes', reader.id)
  const delayedNotice = (await inbox(reader)).find(item => item.subject.id === delayed.id)
  assert.ok(delayedNotice, 'Creating a record with an assignee also creates a notice')
  const held = await create('Assignment the reader can still open', reader.id)
  const heldCount = await h.db.prepare("SELECT count(*) AS n FROM channel_deliveries WHERE operator_id=? AND kind='record-assigned' AND state='held'").bind(reader.id).first()
  assert.equal(heldCount.n, 2)

  const policy = await h.db.prepare(`SELECT p.id,p.rules_json FROM authority_policies p
   JOIN authority_memberships m ON m.policy_id=p.id WHERE m.app_id=? AND m.principal_id=?`)
   .bind(appId, reader.id).first()
  const filteredRules = JSON.parse(policy.rules_json).map(rule => rule.entityId === entityId ? {
   ...rule, rows: {kind: 'condition', fieldId: titleId, op: 'in', value: ['Review the stock count', 'Assignment the reader can still open']},
  } : rule)
  const changeRules = rules => h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?')
   .bind(rules, policy.id).run()
  await changeRules(JSON.stringify(filteredRules))
  const withdrawn = (await inbox(reader)).find(item => item.id === delayedNotice.id)
  assert.equal(withdrawn.title, 'Notification unavailable')
  assert.equal(withdrawn.body, '')
  assert.deepEqual(withdrawn.subject, {kind: 'record-assigned', id: null, label: 'Unavailable', available: false})
  await h.db.prepare("UPDATE workspace_settings SET quiet_hours_start='00:00',quiet_hours_end='00:00',version=version+1").run()
  // Dispatch the readable assignment first, while the unreadable one is still in the held group.
  const due = Date.now()
  await h.db.prepare("UPDATE channel_deliveries SET due_at=CASE WHEN notification_id=? THEN ? ELSE ? END WHERE operator_id=? AND state='held'")
   .bind(delayedNotice.id, due, due - 1, reader.id).run()
  await wake()
  const released = (await mail()).slice(1)
  assert.equal(released.length, 1, 'An unreadable assignment must not block an authorized email held for the same recipient')
  const releasedText = released[0].content.find(part => part.type === 'text/plain').value
  assert.ok(releasedText.includes(h.origin + `/app/records/${appId}/${entityId}/${held.id}`))
  assert.ok(!releasedText.includes(delayed.id))
  const delivery = notificationId => h.db.prepare('SELECT state FROM channel_deliveries WHERE notification_id=?').bind(notificationId).first()
  assert.equal((await delivery(delayedNotice.id)).state, 'failed')
  await changeRules(policy.rules_json)

  const ownerPage = await pageFor(owner)
  await ownerPage.goto(h.origin + `/app/records/${appId}/${entityId}`)
  await baseAction(ownerPage, 'Edit fields')
  const toggle = ownerPage.getByLabel('Notify people when they’re added', {exact: true})
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await ownerPage.getByRole('button', {name: 'Preview schema changes', exact: true}).click()
  await ownerPage.getByLabel('I reviewed the data changes and owner access.', {exact: true}).check()
  const adopted = ownerPage.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/release.adopt'))
  await ownerPage.getByRole('button', {name: 'Adopt schema', exact: true}).click()
  assert.equal((await adopted).status(), 200)
  schemaVersion++
  assert.equal((await read(owner, schemaPath)).tables[0].fields[1].notifyOnAssignment, false)
  await create('Muted field', reader.id)
  await wake()
  assert.equal((await inbox(reader)).length, 3)
  assert.deepEqual(await inbox(owner), [])
  await read(outsider, '/api/v1/notifications', undefined, 403)
  assert.equal((await mail()).length, 2)
 } finally {
  try { await browser?.close() } finally { await h.close() }
 }
})
