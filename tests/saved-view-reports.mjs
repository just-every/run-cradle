import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { contract } from './contract.mjs'
import { recordsImportBrowserRuntime } from './helpers/records-import-browser-runtime.mjs'
import { baseHttpSession } from './helpers/base-http-session.mjs'
import { adoptFixtureOperators } from './helpers/base-fixture-auth.mjs'
import { displayAction } from './helpers/records-table-tools.mjs'
import { createUlid } from '../src/core/shared/ids.ts'
import { RECORD_SCHEMA_ENTITY_ID } from '../src/domains/records/contracts.ts'
import { parseCsv } from '../src/domains/portability/csv.ts'
import { newField } from '../src/ui/records/schema/templates.ts'

const timezone = 'Asia/Kathmandu'
const minute = 60_000
const day = 24 * 60 * minute
const recipientAddress = 'report-reader@example.test'

contract('REPORT-001', 'saved-view schedules send one policy-scoped summary and CSV per operator, and record provider acceptance', async () => {
  const h = await recordsImportBrowserRuntime(0, { bindings: { WORKSPACE_TIMEZONE: timezone } })
  let browser
  try {
    const session = async cookie => {
      const response = await fetch(h.origin + '/auth/csrf', { headers: { cookie } })
      assert.equal(response.status, 200)
      return { cookie, csrf: (await response.json()).csrfToken }
    }
    const owner = await session(h.cookie)
    async function call(route, input, { actor = owner, status = 200 } = {}) {
      const response = await fetch(h.origin + route, {
        method: input === undefined ? 'GET' : 'POST',
        headers: { cookie: actor.cookie, origin: h.origin, 'content-type': 'application/json', 'x-csrf-token': actor.csrf },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      })
      assert.equal(response.status, status, await response.clone().text())
      return response.json()
    }
    async function command(action, input, expected = []) {
      const { data } = await call('/api/v1/commands/' + action, { commandId: createUlid(), expected, input })
      assert.equal(data.state, 'committed', JSON.stringify(data))
      return data.value
    }
    const appId = createUlid(), entityId = createUlid()
    const title = newField('Order'), units = newField('Units', 'number'), privateNotes = newField('Private notes')
    const { data: preview } = await call('/api/v1/records/schema-preview', {
      appId, name: 'Order fulfilment', tables: [{ id: entityId, label: 'Orders', primaryFieldId: title.id, fields: [title, units, privateNotes] }],
    })
    await command('release.adopt', { kind: 'manual_schema', previewId: preview.id })
    const { data: schema } = await call(`/api/v1/apps/${appId}/entities/${entityId}`)
    const expectedSchema = [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId }, version: schema.version }]
    for (const [name, quantity, notes] of [['Reader order', '3', 'Restricted A'], ['Owner order', '7', 'Restricted B'], ['Outside saved view', '40', 'Restricted C']]) {
      await command('record.create', { appId, entityId, values: { [title.id]: name, [units.id]: quantity, [privateNotes.id]: notes } }, expectedSchema)
    }
    const viewDefinition = {
      appId, entityId, name: 'Dispatch report', display: 'grid', fields: [title.id, units.id, privateNotes.id],
      filter: { kind: 'condition', fieldId: title.id, op: 'contains', value: 'order' }, sort: [], groupBy: [],
      layout: { titleFieldId: title.id }, visibility: 'app', shipped: false,
      summaries: [{ fieldId: units.id, aggregate: 'sum' }, { fieldId: privateNotes.id, aggregate: 'count' }],
    }
    const saveView = overrides => command('view.save', { view: { ...viewDefinition, ...overrides } }, expectedSchema)
    const view = await saveView()
    const privateView = await saveView({ name: 'Personal dispatch', visibility: 'private' })
    const route = `/api/v1/views/${view.id}/reports`
    const operatorId = createUlid(), now = Date.now()
    await h.db.prepare('INSERT INTO operators(id,name,email,active,created_at,updated_at,version) VALUES(?,?,?,1,?,?,1)')
      .bind(operatorId, 'Dispatch reader', recipientAddress, now, now).run()
    await h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,created_at,updated_at) VALUES(?,'human',?,'active',?,?)")
      .bind(operatorId, operatorId, now, now).run()
    await adoptFixtureOperators(h.db)
    const reader = await session((await baseHttpSession(h.origin, recipientAddress)).cookie)
    const otherAppId = createUlid(), otherTitle = newField('Order')
    const { data: otherBase } = await call('/api/v1/records/schema-preview', {
      appId: otherAppId, name: 'Separate company', tables: [{ id: createUlid(), label: 'Orders', primaryFieldId: otherTitle.id, fields: [otherTitle] }],
    })
    await command('release.adopt', { kind: 'manual_schema', previewId: otherBase.id })
    const invite = (baseId, principalId) => call(`/api/v1/records/bases/${baseId}/collaborators`, {
      commandId: createUlid(), principalId, role: 'read-only', version: 0,
    })
    await invite(otherAppId, operatorId)
    const schedule = (recipientId, cadence = 'daily') => ({ operation: 'schedule', recipientId, cadence })
    await call(route, schedule(operatorId), { status: 403 })
    await call(route, undefined, { actor: reader, status: 403 })
    assert.ok(!(await call(route)).data.recipients.some(person => person.id === operatorId))
    await invite(appId, operatorId)

    const policy = await h.db.prepare(`SELECT p.id,p.rules_json FROM authority_memberships m
      JOIN authority_policies p ON p.id=m.policy_id WHERE m.principal_id=? AND m.app_id=?`).bind(operatorId, appId).first()
    // Fixture the own-read restriction separately from export, which still has all rows and fields.
    const rules = JSON.parse(policy.rules_json).flatMap(rule => rule.entityId === entityId ? [
      { ...rule, purposes: ['export'] },
      { ...rule, id: createUlid(), purposes: ['read'], readableFields: [title.id, units.id],
        rows: { kind: 'condition', fieldId: title.id, op: 'eq', value: 'Reader order' } },
    ] : [rule])
    await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules), policy.id).run()
    await call(route, undefined, { actor: reader, status: 403 })
    await call(route, schedule(operatorId), { actor: reader, status: 403 })
    await call(route, schedule(createUlid()), { status: 403 })
    await call(`/api/v1/views/${privateView.id}/reports`, schedule(operatorId), { status: 403 })

    const { data: initial } = await call(route)
    const ownerRecipient = initial.recipients.find(person => person.id !== operatorId)
    assert.ok(ownerRecipient)
    const privateRoute = `/api/v1/views/${privateView.id}/reports`
    const { data: ownPrivate } = await call(privateRoute, schedule(ownerRecipient.id))
    assert.deepEqual(ownPrivate.recipients.map(person => person.id), [ownerRecipient.id])
    await call(privateRoute, { operation: 'stop', reportId: ownPrivate.items[0].id })
    const { data: ownerSchedule } = await call(route, schedule(ownerRecipient.id))
    assert.equal(ownerSchedule.timezone, timezone)
    assert.equal(ownerSchedule.items[0].latest, null)
    await call(route, schedule(ownerRecipient.id))

    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    })
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
    await context.addCookies(h.cookie.split('; ').map(pair => {
      const split = pair.indexOf('=')
      return { name: pair.slice(0, split), value: pair.slice(split + 1), url: h.origin }
    }))
    const page = await context.newPage()
    await page.goto(`${h.origin}/app/records/${appId}/${entityId}`)
    await displayAction(page, view.name)
    await page.getByRole('button', { name: 'Scheduled reports', exact: true }).click()
    await page.getByLabel('Recipient', { exact: true }).selectOption(operatorId)
    await page.getByLabel('Frequency', { exact: true }).selectOption('daily')
    await page.getByRole('button', { name: 'Schedule email', exact: true }).click()
    await page.getByText('Report scheduled.', { exact: true }).waitFor()

    const reports = async () => (await call(route)).data.items
    const worker = await h.runtime.getWorker()
    const tick = scheduledTime => worker.scheduled({ scheduledTime, cron: '* * * * *' })
    const mail = async () => (await h.mailMessages()).filter(message => message.subject === 'Cradle report — Dispatch report')
    const schedules = await reports()
    assert.equal(schedules.length, 2)
    const createdAt = (await h.db.prepare('SELECT MAX(created_at) AS at FROM saved_view_reports').first()).at
    // 09:00 Kathmandu is 03:15 UTC. Pin every tick to the next slot after creation.
    const today = Math.floor((createdAt + 345 * minute) / day) * day + 195 * minute
    const due = today > createdAt ? today : today + day
    await tick(due - minute)
    assert.equal((await mail()).length, 0)
    await Promise.all([tick(due), tick(due)])
    await tick(due)
    const messages = await mail()
    assert.equal(messages.length, 2)
    const find = email => messages.find(message => message.personalizations[0].to[0].email === email)
    const text = message => message.content.find(part => part.type === 'text/plain').value
    const csv = message => {
      assert.equal(message.attachments.length, 1)
      assert.match(message.attachments[0].filename, /\.csv$/)
      return parseCsv(Buffer.from(message.attachments[0].content, 'base64'))
    }
    const full = find(ownerRecipient.email), limited = find(recipientAddress)
    assert.match(text(full), /2 matching records/)
    assert.match(text(full), /Units \(sum\) — 10/)
    assert.match(text(full), /Private notes \(count\) — 2/)
    assert.deepEqual(csv(full).headers, ['Order', 'Units', 'Private notes'])
    assert.deepEqual(csv(full).rows.sort(), [['Owner order', '7', 'Restricted B'], ['Reader order', '3', 'Restricted A']])
    assert.match(text(limited), /1 matching record\b/)
    assert.match(text(limited), /Units \(sum\) — 3/)
    assert.doesNotMatch(text(limited), /Private notes|Restricted|Owner order/)
    assert.deepEqual(csv(limited), { headers: ['Order', 'Units'], rows: [['Reader order', '3']] })

    for (const report of await reports()) {
      assert.equal(report.latest.state, 'accepted')
      assert.ok(report.latest.receiptId)
      assert.match(report.latest.slotLabel, /09:00 Asia\/Kathmandu$/)
    }
    await page.getByRole('button', { name: 'Scheduled reports', exact: true }).click()
    await page.getByRole('button', { name: 'Scheduled reports', exact: true }).click()
    await page.getByText(/Accepted by mail provider/).first().waitFor()

    const stop = async recipientId => call(route, { operation: 'stop', reportId: schedules.find(item => item.recipientId === recipientId).id })
    await stop(ownerRecipient.id)
    await h.db.prepare("UPDATE authority_memberships SET state='removed',version=version+1 WHERE app_id=? AND principal_id=?").bind(appId, operatorId).run()
    await tick(due + day)
    await tick(due + day)
    assert.equal((await mail()).length, 2)
    assert.equal((await reports()).find(item => item.recipientId === operatorId).latest.state, 'failed')
    assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM saved_view_report_deliveries').first()).n, 3)
    await stop(operatorId)

    // Exercise the two other cadences through the HTTP and Worker doors.
    const weekly = await saveView({ name: 'Weekly dispatch' })
    const monthly = await saveView({ name: 'Monthly\t\ndispatch' })
    const cadenceRoute = reportView => `/api/v1/views/${reportView.id}/reports`
    await call(cadenceRoute(weekly), schedule(ownerRecipient.id, 'weekly'))
    await call(cadenceRoute(monthly), schedule(ownerRecipient.id, 'monthly'))
    const firstOfNextMonth = new Date(createdAt + 345 * minute)
    firstOfNextMonth.setUTCMonth(firstOfNextMonth.getUTCMonth() + 1, 1)
    firstOfNextMonth.setUTCHours(3, 15, 0, 0)
    const cadenceTick = Math.max(firstOfNextMonth.getTime(), due + 7 * day)
    await tick(cadenceTick)
    await tick(cadenceTick)
    const localAt = new Date(cadenceTick + 345 * minute)
    const monday = new Date(localAt)
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7)
    const month = new Date(localAt)
    month.setUTCDate(1)
    for (const [reportView, date] of [[weekly, monday], [monthly, month]]) {
      const status = (await call(cadenceRoute(reportView))).data.items[0].latest
      assert.equal(status.state, 'accepted')
      assert.equal(status.slotLabel, date.toISOString().slice(0, 10) + ' at 09:00 ' + timezone)
      const reportName = reportView === monthly ? 'Monthly dispatch' : 'Weekly dispatch'
      const sent = (await h.mailMessages()).filter(message => message.subject === 'Cradle report — ' + reportName)
      assert.equal(sent.length, 1)
      assert.match(sent[0].attachments[0].filename, new RegExp('^' + reportName + ' .*\\.csv$'))
    }

    // An interrupted dispatch may have made it to the provider. Recover it without another send.
    const { id: weeklySchedule } = (await call(cadenceRoute(weekly))).data.items[0]
    const { slot } = await h.db.prepare('SELECT MAX(slot) AS slot FROM saved_view_report_deliveries WHERE report_id=?').bind(weeklySchedule).first()
    const interruptedSlot = slot + 7 * day / minute
    const interruptedAt = Date.now() - 6 * minute
    await h.db.batch([
      h.db.prepare("INSERT INTO saved_view_report_deliveries(id,report_id,slot,slot_label,state,created_at,updated_at) VALUES(?,?,?,?,'dispatching',?,?)")
        .bind(createUlid(), weeklySchedule, interruptedSlot, 'Interrupted slot', interruptedAt, interruptedAt),
      h.db.prepare('UPDATE saved_view_reports SET last_slot=? WHERE id=?').bind(interruptedSlot, weeklySchedule),
    ])
    await tick(cadenceTick + 7 * day)
    await tick(cadenceTick + 7 * day)
    const recovered = (await call(cadenceRoute(weekly))).data.items[0].latest
    assert.equal(recovered.state, 'unknown')
    assert.match(recovered.error, /will not be resent/)
    assert.equal((await h.mailMessages()).filter(message => message.subject === 'Cradle report — Weekly dispatch').length, 1)
  } finally {
    await browser?.close()
    await h.close()
  }
})
