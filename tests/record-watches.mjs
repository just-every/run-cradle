import './helpers/typescript-loader.mjs'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { contract } from './contract.mjs'
import { userAutomationRuntime } from './helpers/user-automation-runtime.mjs'
import { completeFirstRun } from './helpers/complete-first-run.mjs'
import { createUlid } from '../src/core/shared/ids.ts'
import { LAUNCH_APP_ID } from '../src/apps/launch/contracts.ts'

async function inviteWatcher(h) {
  const email = 'record-watcher@example.test'
  await h.request('/auth/invite', { method: 'POST', status: 202, body: { email, displayName: 'Record watcher', role: 'member' } })
  const invitation = (await h.mailMessages()).findLast(mail => mail.personalizations.some(group => group.to.some(to => to.email === email)))
  const text = invitation.content.find(part => part.type === 'text/plain').value
  const url = text.match(/https?:\/\/[^\s<>"']+/g).map(value => new URL(value)).find(url => url.pathname === '/auth/confirm')
  const response = await fetch(h.origin + '/auth/confirm', {
    method: 'POST', redirect: 'manual', headers: { origin: h.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ token: url.searchParams.get('token') }),
  })
  assert.equal(response.status, 303)
  const cookie = response.headers.getSetCookie().map(header => header.split(';')[0]).join('; ')
  await completeFirstRun(h.origin, cookie)
  const operator = (await h.db.prepare('SELECT id FROM operators WHERE email=?').bind(email).first()).id
  await h.request(`/api/v1/records/bases/${h.appId}/collaborators`, { method: 'POST', body: {
    commandId: createUlid(), principalId: operator, version: 0, role: 'editor', destructive: false,
  } })
  const policy = await h.db.prepare('SELECT p.id,p.rules_json FROM authority_policies p JOIN authority_memberships m ON m.policy_id=p.id WHERE m.principal_id=? AND m.app_id=?')
    .bind(operator, h.appId).first()
  assert.equal(await h.db.prepare('SELECT 1 FROM authority_memberships WHERE app_id=? AND principal_id=?').bind(LAUNCH_APP_ID, operator).first(), null)
  return { operator, email, cookie, policyId: policy.id, rules: JSON.parse(policy.rules_json) }
}

async function session(h, cookie) {
  const csrf = (await (await fetch(h.origin + '/auth/csrf', { headers: { cookie } })).json()).csrfToken
  return async (path, { body, at, status = 200 } = {}) => {
    const response = await fetch(h.origin + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, ...(at === undefined ? {} : { 'x-cradle-test-now': String(at) }),
        ...(body ? { origin: h.origin, 'content-type': 'application/json', 'x-csrf-token': csrf } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const value = await response.json()
    assert.equal(response.status, status, `${path}: ${value.error?.message ?? response.status}`)
    return value.data
  }
}

contract('COLLAB-003 NOTIFY-006 NOTIFY-007', 'record, saved view and table controls deduplicate changes and deliver one authorized daily digest on the emitted Worker', async () => {
  const h = await userAutomationRuntime(0, { testClock: true })
  let browser
  try {
    const watcher = await inviteWatcher(h)
    const actor = await session(h, h.cookie), recipient = await session(h, watcher.cookie)
    const settings = await actor('/api/v1/settings')
    await actor('/api/v1/commands/settings.update', { body: {
      commandId: createUlid(), expected: [], input: { version: settings.version, changes: { timezone: 'UTC', quietHoursStart: '00:00', quietHoursEnd: '00:00' } },
    } })
    const table = `/app/records/${h.appId}/${h.entityId}`
    const api = `/api/v1/apps/${h.appId}/entities/${h.entityId}/watch`
    const patch = async (request, record, changes, at) => (await request('/api/v1/commands/record.patch', {
      at, body: { commandId: createUlid(), expected: [{ ref: record.ref, version: record.version }], input: { ref: record.ref, changes } },
    })).value
    let a = await patch(actor, (await h.create('First record')).record, { [h.statusId]: 'Tracked' })
    let b = await patch(actor, (await h.create('Second record')).record, { [h.statusId]: 'Tracked' })
    let c = (await h.create('Outside the saved view')).record
    const view = (await actor('/api/v1/commands/view.save', { body: {
      commandId: createUlid(), expected: [], input: { view: {
        appId: h.appId, entityId: h.entityId, name: 'Tracked items', display: 'grid', fields: [h.nameId, h.statusId],
        filter: { kind: 'condition', fieldId: h.statusId, op: 'eq', value: 'Tracked' }, sort: [], groupBy: [],
        layout: { titleFieldId: h.nameId }, visibility: 'app', shipped: false,
      } },
    } })).value

    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--no-sandbox'] })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addCookies(watcher.cookie.split('; ').map(cookie => {
      const end = cookie.indexOf('=')
      return { name: cookie.slice(0, end), value: cookie.slice(end + 1), url: h.origin }
    }))
    const page = await context.newPage()
    const choose = async (target, frequency = 'immediate') => {
      await page.getByRole('button', { name: `Watch ${target}`, exact: true }).click()
      const sheet = page.getByRole('dialog', { name: `Watch ${target}`, exact: true })
      const delivery = sheet.getByLabel('Delivery')
      await delivery.waitFor()
      const saved = page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/watch'))
      await delivery.selectOption(frequency)
      assert.equal((await saved).status(), 200)
      await sheet.getByRole('button', { name: 'Close' }).click()
    }
    await page.goto(h.origin + table)
    await choose('table')
    await page.getByRole('navigation', { name: 'Record views' }).getByRole('link', { name: 'Tracked items' }).click()
    await choose('view')
    await page.goto(h.origin + table + '/' + a.id)
    await choose('record')
    assert.deepEqual(await actor(api), { frequency: null }, 'Watch settings belong to the signed-in operator')
    assert.deepEqual(await recipient(api + '/view/' + view.id), { frequency: 'immediate' })

    const day = new Date()
    day.setUTCDate(day.getUTCDate() + 1)
    day.setUTCHours(8, 0, 0, 0)
    const start = +day, minute = 60_000, digestAt = start + 60 * minute
    async function tick(at) {
      const result = await (await h.runtime.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: at })
      assert.equal(result.outcome, 'ok', JSON.stringify(result))
    }
    const notices = async () => (await recipient('/api/v1/notifications')).items.filter(item => item.kind.startsWith('record-watch'))
    const mail = async () => (await h.mailMessages()).filter(message => message.personalizations.some(group => group.to.some(to => to.email === watcher.email))
      && ['Watched record changed', 'Daily record watch digest'].includes(message.subject))

    a = await patch(recipient, a, { [h.nameId]: 'My own change' }, start)
    await tick(start + 1000)
    assert.deepEqual(await notices(), [])
    assert.deepEqual(await mail(), [])

    a = await patch(actor, a, { [h.nameId]: 'First external change' }, start + minute)
    await tick(start + minute + 1000)
    assert.equal((await notices()).length, 1)
    assert.equal((await notices())[0].subject.href, table + '/' + a.id)
    assert.equal((await mail()).length, 1, 'Three overlapping watches produce one provider send')
    assert.ok((await mail())[0].content[0].value.includes(h.origin + table + '/' + a.id))
    a = await patch(actor, a, { [h.nameId]: 'Coalesced unread change' }, start + 2 * minute)
    await tick(start + 2 * minute + 1000)
    await tick(start + 3 * minute)
    assert.equal((await notices()).length, 1)
    assert.equal((await notices())[0].version, 2)
    assert.equal((await mail()).length, 1, 'An unread repeat within 60 minutes keeps one email')

    const mark = { commandId: createUlid(), expected: [], input: { notificationId: (await notices())[0].id } }
    assert.equal((await recipient('/api/v1/commands/notification.read', { body: mark })).state, 'committed')
    assert.equal((await recipient('/api/v1/commands/notification.read', { body: mark })).state, 'committed')
    assert.ok((await notices())[0].readAt)
    await recipient(api, { body: { frequency: null } })
    await recipient(api + '/view/' + view.id, { body: { frequency: 'daily' } })
    await recipient(api + '/record/' + a.id, { body: { frequency: 'daily' } })
    assert.deepEqual(await recipient(api), { frequency: null })
    a = await patch(actor, a, { [h.nameId]: 'First digest change' }, start + 10 * minute)
    b = await patch(actor, b, { [h.nameId]: 'Second digest change' }, start + 11 * minute)
    c = await patch(actor, c, { [h.nameId]: 'Excluded by the saved filter' }, start + 12 * minute)
    b = await patch(actor, b, { [h.nameId]: 'Second digest change' }, start + 13 * minute)
    await tick(digestAt - 1000)
    b = await patch(actor, b, { [h.statusId]: 'Outside' }, digestAt - 500)
    assert.equal((await notices()).length, 1)
    assert.equal((await mail()).length, 1)
    await tick(digestAt)
    await tick(digestAt + minute)
    const daily = (await notices()).filter(item => item.kind === 'record-watch-digest')
    assert.equal(daily.length, 1)
    assert.equal(daily[0].subject.available, true)
    assert.deepEqual(daily[0].changes.map(change => change.href), [table + '/' + a.id, table + '/' + b.id])
    const dailyMail = (await mail()).filter(message => message.subject === 'Daily record watch digest')
    assert.equal(dailyMail.length, 1)
    const lines = dailyMail[0].content.find(part => part.type === 'text/plain').value.split('\n').slice(1)
    assert.equal(lines.length, 2)
    assert.ok(lines[0].endsWith(table + '/' + a.id) && lines[1].endsWith(table + '/' + b.id))

    const latest = await actor('/api/v1/settings')
    await actor('/api/v1/commands/settings.update', { body: {
      commandId: createUlid(), expected: [], input: { version: latest.version, changes: { quietHoursStart: '09:00', quietHoursEnd: '10:00' } },
    } })
    await recipient(api + '/record/' + c.id, { body: { frequency: 'immediate' } })
    c = await patch(actor, c, { [h.nameId]: 'Immediate mail held at revocation' }, digestAt + 2 * minute)
    a = await patch(actor, a, { [h.nameId]: 'Waiting at revocation' }, digestAt + 2 * minute)
    await tick(digestAt + 3 * minute)
    assert.equal((await notices()).find(item => item.subject.href === table + '/' + c.id)?.deliveryState, 'held')
    assert.equal((await mail()).length, 2)
    const revoked = watcher.rules.map(rule => rule.entityId === h.entityId
      ? { ...rule, rows: { kind: 'condition', fieldId: h.nameId, op: 'eq', value: 'No matching record' } } : rule)
    await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(revoked), watcher.policyId).run()
    await recipient(api + '/record/' + a.id, { status: 404, body: { frequency: 'immediate' } })
    a = await patch(actor, a, { [h.nameId]: 'Changed after revocation' }, digestAt + 4 * minute)
    await tick(digestAt + 60 * minute)
    await tick(digestAt + 24 * 60 * minute)
    assert.equal((await mail()).length, 2)
    const retained = await notices()
    assert.equal(retained.length, 3, 'No new inbox entry after access is revoked')
    assert.ok(retained.every(item => !item.subject.available && !item.subject.href && !item.changes?.length && !item.body))

    await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(watcher.rules), watcher.policyId).run()
    const quietDay = digestAt + 24 * 60 * minute
    await recipient(api + '/record/' + b.id, { body: { frequency: 'immediate' } })
    b = await patch(actor, b, { [h.nameId]: 'First held watch email' }, quietDay + 2 * minute)
    c = await patch(actor, c, { [h.nameId]: 'Second held watch email' }, quietDay + 2 * minute)
    await tick(quietDay + 3 * minute)
    const held = (await notices()).filter(item => item.deliveryState === 'held')
    assert.equal(held.length, 2)
    await tick(quietDay + 60 * minute)
    const combined = (await h.mailMessages()).filter(message => message.subject === 'Your Cradle notifications')
    assert.equal(combined.length, 1, 'Quiet-hours watch mail groups by recipient')
    const combinedText = combined[0].content.find(part => part.type === 'text/plain').value
    assert.ok(combinedText.includes(table + '/' + b.id) && combinedText.includes(table + '/' + c.id))

    const prefs = await recipient('/api/v1/preferences')
    await recipient('/api/v1/commands/preferences.update', { body: {
      commandId: createUlid(), expected: [], input: { version: prefs.version, preferences: {
        timezone: prefs.timezone, mutedKinds: ['decision-assigned'],
        digestEnabled: prefs.digestEnabled, progressEnabled: prefs.progressEnabled,
      } },
    }, status: 403 })
    await page.goto(h.origin + '/app/notifications')
    await page.getByText('Watch email preferences', { exact: true }).click()
    await page.getByRole('checkbox', { name: 'Mute record-watch', exact: true }).check()
    await page.getByRole('checkbox', { name: 'Mute record-watch-digest', exact: true }).check()
    const preferencesReloaded = page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith('/api/v1/preferences'))
    await page.getByRole('button', { name: 'Save my preferences', exact: true }).click()
    await preferencesReloaded
    assert.deepEqual((await recipient('/api/v1/preferences')).mutedKinds, ['record-watch', 'record-watch-digest'])
    assert.equal(await h.db.prepare('SELECT 1 FROM authority_memberships WHERE app_id=? AND principal_id=?').bind(LAUNCH_APP_ID, watcher.operator).first(), null)
    const mutedAt = quietDay + 121 * minute
    await patch(actor, c, { [h.nameId]: 'Muted immediate email' }, mutedAt)
    await patch(actor, a, { [h.nameId]: 'Muted digest email' }, mutedAt)
    await tick(mutedAt + 1000)
    await tick(digestAt + 48 * 60 * minute)
    const muted = (await notices()).filter(item => ![...retained, ...held].some(prior => prior.id === item.id))
    assert.deepEqual(muted.map(item => [item.kind, item.deliveryState]).sort(), [['record-watch', 'muted'], ['record-watch-digest', 'muted']])
    assert.equal((await mail()).length, 2, 'Muting email preserves both inbox notices without sending either message')
  } finally {
    await browser?.close()
    await h.close()
  }
})
