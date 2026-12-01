import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../src/core/shared/ids.ts'
import { channelLegacyPolicyRules } from '../src/domains/channels/setup.server.ts'
import { CHANNEL_APP } from '../src/domains/channels/settings.server.ts'
import { contract } from './contract.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { recordsJourney } from './helpers/records-browser-journey.mjs'
import { baseAction } from './helpers/records-base-menu.mjs'
import { tableAction } from './helpers/records-table-tools.mjs'
import { browserCall, liveCommand } from './helpers/records-live-fixture.mjs'
import { createFixtureAuth } from './helpers/base-fixture-auth.mjs'
import { assertPushDelivery, mobilePushReceiver, pushEndpoint, pushPath, stubBrowserProvider } from './helpers/mobile-push-receiver.mjs'
import { verifyEditorAttachments } from './helpers/mobile-editor-attachments.mjs'

const photo = fileURLToPath(new URL('./fixtures/gallery/pump.png', import.meta.url))
const image = name => fileURLToPath(new URL(`./fixtures/mobile/${name}.png`, import.meta.url))
const barcode = '00123456789'
const qr = 'CRADLE-QR-0042'

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }

async function pageFor(context, origin, cookie, push = false) {
  const separator = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }])
  if (push) {
    await context.grantPermissions(['notifications'], { origin })
    await stubBrowserProvider(context)
  }
  return context.newPage()
}

async function createMobileRecords(page, origin) {
  const j = recordsJourney(page, origin, '', 390)
  await page.goto(`${origin}/app/records`)
  await baseAction(page, 'New base', j.action)
  await page.getByLabel('Base name', { exact: true }).fill('Mobile inventory')
  await page.getByLabel('Table name', { exact: true }).fill('Assets')
  await page.getByLabel('Field name', { exact: true }).fill('Asset')
  await j.field('Asset code', 'barcode')
  await j.field('Inspection photo', 'attachment')
  await j.field('Other photo', 'attachment')
  await j.action(page.getByRole('button', { name: 'Preview schema changes', exact: true }))
  await page.getByRole('heading', { name: 'Review schema changes', exact: true }).waitFor()
  await j.setChecked(page.getByLabel('I reviewed the data changes and owner access.'), true)
  await j.command(page.getByRole('button', { name: 'Adopt schema', exact: true }), 'release.adopt')
  await page.getByRole('link', { name: 'Open Mobile inventory', exact: true }).click()

  await page.getByRole('button', { name: 'New record', exact: true }).click()
  await page.getByLabel('Asset', { exact: true }).fill('Pump inspection')
  await page.getByRole('button', { name: 'Scan Asset code', exact: true }).click()
  await page.getByLabel('Choose barcode image', { exact: true }).setInputFiles(photo)
  await expect(page.getByRole('alert')).toContainText('No barcode or QR code found')
  const camera = page.getByLabel('Take a barcode photo', { exact: true })
  await expect(camera).toHaveAttribute('capture', 'environment')
  await camera.setInputFiles(image('code128'))
  await expect(page.getByLabel('Asset code', { exact: true })).toHaveValue(barcode)

  const capture = page.getByLabel('Take photo for Inspection photo', { exact: true })
  await expect(capture).toHaveAttribute('capture', 'environment')
  await capture.setInputFiles(photo)
  const upload = page.locator('label').filter({ hasText: /^Take photo for Inspection photo$/ }).locator('..')
  await upload.getByRole('button', { name: 'Upload file', exact: true }).click()
  await expect(upload.getByRole('button', { name: 'File verified', exact: true })).toBeVisible()
  const row = await j.command(page.getByRole('button', { name: 'Save record', exact: true }), 'record.create')
  const { appId, entityId } = row.ref
  const path = `/app/records/${appId}/${entityId}`
  await page.goto(origin + path + '/' + row.id)
  await expect(page.getByRole('heading', { name: 'Pump inspection', exact: true })).toBeVisible()
  await expect(page.getByText(barcode, { exact: true })).toBeVisible()
  const attachment = await page.getByRole('link', { name: 'Open attachment', exact: true }).getAttribute('href')
  const stored = await page.request.get(origin + attachment)
  assert.equal(stored.status(), 200)
  assert.ok((await stored.body()).equals(await readFile(photo)), 'The record points to the exact privately stored photo')
  assert.equal((await fetch(origin + attachment, { redirect: 'manual' })).status, 401)

  await page.goto(origin + path)
  await j.record({ Asset: 'Similar value', 'Asset code': `prefix-${barcode}` })
  await j.record({ Asset: 'Restricted value', 'Asset code': barcode })

  await page.getByRole('button', { name: 'New record', exact: true }).click()
  await page.getByLabel('Asset', { exact: true }).fill('QR inspection')
  await page.getByRole('button', { name: 'Scan Asset code', exact: true }).click()
  await page.getByLabel('Choose barcode image', { exact: true }).setInputFiles(image('qr'))
  await expect(page.getByLabel('Asset code', { exact: true })).toHaveValue(qr)
  const qrRow = await j.command(page.getByRole('button', { name: 'Save record', exact: true }), 'record.create')

  const schema = await browserCall(page, `/api/v1/apps/${appId}/entities/${entityId}`)
  return { path, row, qrRow, schema }
}

async function addPeer(h, schema) {
  const id = createUlid(), now = Date.now(), name = 'Mobile operator'
  await h.db.batch([
    h.db.prepare('INSERT INTO operators(id,name,email,active,created_at,updated_at) VALUES(?,?,?,1,?,?)').bind(id, name, 'mobile-operator@example.test', now, now),
    h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,created_at,updated_at) VALUES(?,'human',?,'active',?,?)").bind(id, id, now, now),
    h.db.prepare("UPDATE workspace_settings SET quiet_hours_start='00:00',quiet_hours_end='00:00',version=version+1"),
  ])
  const original = await h.db.prepare('SELECT rules_json FROM authority_policies WHERE app_id=?').bind(schema.appId).first()
  const rules = JSON.parse(original.rules_json).map(rule => ({
    ...rule, id: createUlid(), principals: [{ id, kind: 'human' }],
    ...(rule.entityId === schema.id ? { rows: { kind: 'condition', fieldId: schema.fields.find(field => field.label === 'Asset').id, op: 'ne', value: 'Restricted value' } } : {}),
  }))
  for (const [appId, entries] of [[schema.appId, rules], [CHANNEL_APP, channelLegacyPolicyRules(id)]]) {
    const policyId = createUlid()
    await h.db.batch([
      h.db.prepare('INSERT INTO authority_policies(id,app_id,name,rules_json,version,created_at,updated_at) VALUES(?,?,?,?,1,?,?)')
        .bind(policyId, appId, 'Mobile acceptance', JSON.stringify(entries), now, now),
      h.db.prepare("INSERT INTO authority_memberships(principal_id,app_id,policy_id,state,version) VALUES(?,?,?,'active',1)").bind(id, appId, policyId),
    ])
  }
  const auth = await createFixtureAuth(h.db, { appOrigin: h.origin, sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development' }, id)
  const { cookie } = await auth.signIn(id)
  return { id, cookie }
}

async function verifyLookup(page, h, records) {
  for (const [fixture, record, title] of [['code128', records.row, 'Pump inspection'], ['qr', records.qrRow, 'QR inspection']]) {
    await page.goto(h.origin + records.path)
    await expect(page.getByRole('link', { name: 'Similar value', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Restricted value', exact: true })).toHaveCount(0)
    await tableAction(page, 'Find')
    await page.getByRole('button', { name: 'Scan to find a record', exact: true }).click()
    await page.getByLabel('Choose barcode image', { exact: true }).setInputFiles(image(fixture))
    await expect(page.getByText('1 of 1 matching cells', { exact: true })).toBeVisible()
    await expect(page.locator(`.cr-grid-match[data-record-id="${record.id}"]`)).toBeVisible()
    await page.getByRole('link', { name: 'Open matching record', exact: true }).click()
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
  }
}

async function verifyPush(ownerPage, page, h, records, peer, receiver) {
  const session = await page.context().newCDPSession(page)
  const registrations = []
  session.on('ServiceWorker.workerRegistrationUpdated', event => registrations.push(...event.registrations))
  await session.send('ServiceWorker.enable')
  await page.goto(h.origin + '/app/notifications')
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  const { data: manifestText } = await session.send('Page.getAppManifest')
  const manifest = JSON.parse(manifestText)
  assert.equal(manifest.display, 'standalone')
  assert.equal(new URL(manifest.start_url, h.origin).pathname, '/app')
  assert.deepEqual((await session.send('Page.getInstallabilityErrors')).installabilityErrors, [])
  await page.getByRole('button', { name: 'Turn on device notifications', exact: true }).click()
  const off = page.getByRole('button', { name: 'Turn off device notifications', exact: true })
  await expect(off).toBeVisible()

  assert.equal((await browserCall(ownerPage, pushPath, { action: 'status', endpoint: pushEndpoint })).enabled, false)
  await browserCall(ownerPage, pushPath, { action: 'enable', endpoint: pushEndpoint }, 409)
  await browserCall(ownerPage, pushPath, { action: 'enable', endpoint: 'https://127.0.0.1/fcm/send/no' }, 400)
  assert.equal((await fetch(h.origin + pushPath, { redirect: 'manual' })).status, 401)

  const notify = row => browserCall(ownerPage, '/api/v1/commands/comment.add', liveCommand({
    subject: row.ref, body: 'Needs a second inspection.', mentions: [peer.id],
  }, [{ ref: row.ref, version: row.version }]))
  const wake = async () => {
    const worker = await h.runtime.getWorker()
    const wakeId = createUlid()
    const result = await worker.queue('cradle-work', [{ id: wakeId, timestamp: Date.now(), attempts: 1, body: { kind: 'cradle.channels.wake.v1' } }])
    assert.deepEqual(result.explicitAcks, [wakeId])
  }
  assert.equal((await notify(records.row)).state, 'committed')
  await wake()
  assert.equal(receiver.requests.length, 1)
  await assertPushDelivery(receiver.requests[0], await page.evaluate(() => window.mobileTestSubscriptionKey))

  const registered = registrations.find(item => !item.isDeleted && new URL(item.scopeURL).pathname === '/app')
  assert.ok(registered)
  await session.send('ServiceWorker.deliverPushMessage', { origin: h.origin, registrationId: registered.registrationId, data: '' })
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    return (await registration.getNotifications()).map(item => ({ title: item.title, body: item.body }))
  })).toEqual([{ title: 'Cradle', body: 'You have a new workspace notification.' }])
  await page.reload()
  await expect(page.getByRole('heading', { name: 'You were mentioned in a comment', exact: true })).toBeVisible()
  await expect(off).toBeVisible()
  await off.click()
  await expect(page.getByRole('button', { name: 'Turn on device notifications', exact: true })).toBeVisible()
  assert.equal((await notify(records.qrRow)).state, 'committed')
  await wake()
  assert.equal(receiver.requests.length, 1, 'Opting out stopped subsequent push')
}

contract('MOBILE-002', 'Chromium verifies Cradle installability, opts in to real channel push, attaches a photo and scans codes under record policy', async () => {
  const receiver = await mobilePushReceiver()
  const profile = await mkdtemp(join(tmpdir(), 'cradle-mobile-chromium-'))
  let h, browser, persistent
  try {
    h = await recordsBrowserRuntime(0, { networkEdge: request => receiver.edge(request) })
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    const ownerPage = await pageFor(await browser.newContext(phone), h.origin, h.cookie)
    const records = await createMobileRecords(ownerPage, h.origin)
    const peer = await addPeer(h, records.schema)
    const lookupPage = await pageFor(await browser.newContext(phone), h.origin, peer.cookie)
    await verifyLookup(lookupPage, h, records)
    await lookupPage.context().close()
    // Chromium refuses installation in an incognito browser context.
    persistent = await chromium.launchPersistentContext(profile, {
      ...phone, channel: 'chromium', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      env: { ...process.env, XDG_CACHE_HOME: join(profile, 'cache'), XDG_CONFIG_HOME: join(profile, 'config'), XDG_DATA_HOME: join(profile, 'data') },
    })
    const peerPage = await pageFor(persistent, h.origin, peer.cookie, true)
    await verifyPush(ownerPage, peerPage, h, records, peer, receiver)
    await verifyEditorAttachments(peerPage, ownerPage, h, records, peer, photo)
  } finally {
    await persistent?.close()
    await browser?.close()
    await h?.close()
    await receiver.close()
    await rm(profile, { recursive: true, force: true })
  }
})
