import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../src/core/shared/ids.ts'
import { contract } from './contract.mjs'
import { recordsImportBrowserRuntime } from './helpers/records-import-browser-runtime.mjs'
import { workbookDoors } from './helpers/workbook-http.mjs'
import { fileStoreActors } from './helpers/file-stores-actors.mjs'
import { browserCookies } from './helpers/session-cookies.mjs'

const fixtures = await Promise.all([
  ['cooler.png', 'image/png', './fixtures/gallery/cooler.png'],
  ['pages.pdf', 'application/pdf', './fixtures/attachment-preview/pages.pdf'],
  ['tone.wav', 'audio/wav', './fixtures/attachment-preview/tone.wav'],
  ['clip.webm', 'video/webm', './fixtures/attachment-preview/clip.webm'],
].map(async ([name, mimeType, path]) => ({ name, mimeType, buffer: await readFile(new URL(path, import.meta.url)) })))

async function createRecord(runtime, width) {
  const doors = await workbookDoors(runtime)
  const appId = createUlid(), entityId = createUlid(), nameId = createUlid(), fieldId = createUlid(), otherFieldId = createUlid()
  const label = `Site visit ${width}`
  const preview = await doors.call('/api/v1/records/schema-preview', { appId, name: `Inspections ${width}`, tables: [{
    id: entityId, label: 'Inspections', primaryFieldId: nameId, fields: [
      { id: nameId, label: 'Name', type: 'text', required: true, unique: false },
      { id: fieldId, label: 'Visit files', type: 'attachment', required: false, unique: false },
      { id: otherFieldId, label: 'Other files', type: 'attachment', required: false, unique: false },
    ],
  }] })
  await doors.command('release.adopt', { kind: 'manual_schema', previewId: preview.id })
  const schema = await doors.call(`/api/v1/apps/${appId}/entities/${entityId}`)
  const { value } = await doors.command('record.create', { appId, entityId, values: { [nameId]: label } }, [
    { ref: { appId, entityId: '00000000000000000000000001', recordId: entityId }, version: schema.version },
  ])
  const path = `${appId}/${entityId}/${value.id}`
  return { appId, entityId, nameId, fieldId, otherFieldId, label, pageUrl: `${runtime.origin}/app/records/${path}` }
}

async function uploadFiles(page, record) {
  await page.goto(record.pageUrl)
  await page.getByRole('button', { name: 'Edit record', exact: true }).click()
  for (const [index, fixture] of fixtures.entries()) {
    if (index > 0) await page.getByRole('button', { name: 'Add another file', exact: true }).click()
    const picker = page.locator(`input[type=file][id="field-${record.fieldId}"]`)
    await picker.setInputFiles(fixture)
    await picker.locator('../..').getByRole('button', { name: 'Upload file', exact: true }).click()
    await expect(page.getByRole('button', { name: 'File verified', exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Save record', exact: true }).click()
  await expect(page.getByRole('heading', { name: record.label, exact: true })).toBeVisible()
}

async function checkPreview(page, fixture) {
  const opener = page.getByRole('button', { name: `Preview ${fixture.name}`, exact: true })
  const response = page.waitForResponse(result => /\/files\/[^/]+\/preview$/.test(result.url()))
  await opener.click()
  const dialog = page.getByRole('dialog', { name: `Preview ${fixture.name}`, exact: true })
  await expect(dialog).toBeVisible()
  const inline = await response
  assert.ok([200, 206].includes(inline.status()), inline.url())
  assert.equal(inline.headers()['content-type'], fixture.mimeType)
  assert.equal(inline.headers()['content-disposition'], 'inline')
  assert.equal(inline.headers()['cache-control'], 'private, no-store')

  if (fixture.mimeType === 'application/pdf') {
    const pixel = label => dialog.getByRole('img', { name: label }).evaluate(canvas =>
      Array.from(canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data))
    assert.deepEqual(await pixel('pages.pdf, page 1'), [0, 0, 255, 255])
    await dialog.getByRole('button', { name: 'Next page' }).click()
    // Page two is a JPEG 2000 scan and needs PDF.js's bundled decoder.
    assert.deepEqual(await pixel('pages.pdf, page 2'), [0, 255, 0, 255])
  } else if (fixture.mimeType.startsWith('image/')) {
    await expect.poll(() => dialog.getByRole('img', { name: fixture.name }).evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
  } else {
    const player = dialog.locator(fixture.mimeType.startsWith('video/') ? 'video' : 'audio')
    await expect.poll(() => player.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(1)
    assert.equal(await player.evaluate(element => element.controls && element.duration > 0), true)
  }

  const bounds = await dialog.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
  const downloading = page.waitForEvent('download')
  await page.getByRole('link', { name: `Download ${fixture.name}`, exact: true }).click()
  const download = await downloading
  assert.equal(download.suggestedFilename(), fixture.name)
  assert.deepEqual(await readFile(await download.path()), fixture.buffer)
  return { url: inline.url(), downloadUrl: download.url() }
}

async function checkAuthority(runtime, page, record, reader, { url, downloadUrl }, foreignReader, previous) {
  const range = { Range: 'bytes=4-15' }
  async function read(headers = {}) {
    return page.evaluate(async ({ url, headers }) => {
      const response = await fetch(url, { headers })
      return {
        status: response.status,
        range: response.headers.get('Content-Range'),
        body: Array.from(new Uint8Array(await response.arrayBuffer())),
      }
    }, { url, headers })
  }
  const video = fixtures.find(fixture => fixture.mimeType === 'video/webm').buffer
  assert.deepEqual(await read(range), { status: 206, range: `bytes 4-15/${video.length}`, body: Array.from(video.subarray(4, 16)) })
  assert.deepEqual(await read({ Range: 'bytes=-4' }), {
    status: 206, range: `bytes ${video.length - 4}-${video.length - 1}/${video.length}`, body: Array.from(video.subarray(-4)),
  })
  assert.deepEqual(await read({ Range: `bytes=${video.length}-` }), { status: 416, range: `bytes */${video.length}`, body: [] })

  if (foreignReader && previous) {
    for (const [cookie, urls] of [[foreignReader.cookie, [url, downloadUrl]], [reader.cookie, [previous.url, previous.downloadUrl]]]) {
      for (const foreignUrl of urls) {
        const response = await fetch(foreignUrl, { headers: { cookie, ...range } })
        assert.equal(response.status, 404, 'An operator in a different base cannot reuse the file URL')
        await response.arrayBuffer()
      }
    }
  }

  const policy = await runtime.db.prepare('SELECT p.id,p.rules_json FROM authority_policies p JOIN authority_memberships m ON m.policy_id=p.id WHERE m.app_id=? AND m.principal_id=?').bind(record.appId, reader.id).first()
  const rules = JSON.parse(policy.rules_json)
  const restrict = rule => runtime.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?')
    .bind(JSON.stringify(rules.map(value => value.entityId === record.entityId ? rule(value) : value)), policy.id).run()
  const hideField = fieldId => restrict(rule => ({ ...rule, readableFields: rule.readableFields.filter(id => id !== fieldId) }))

  await hideField(record.otherFieldId)
  assert.equal((await read(range)).status, 206, 'Upload belongs to the chosen attachment field')
  await hideField(record.fieldId)
  assert.equal((await read()).status, 404, 'A retained preview URL refuses revoked field access')
  assert.equal((await read(range)).status, 404, 'A retained media range request also refuses revoked field access')
  assert.equal((await page.request.get(downloadUrl)).status(), 404, 'A retained download URL also refuses revoked field access')
  await restrict(rule => ({ ...rule, rows: { kind: 'condition', fieldId: record.nameId, op: 'eq', value: 'Hidden visit' } }))
  assert.equal((await read()).status, 404, 'A retained preview URL refuses revoked row access')
  assert.equal((await page.request.get(downloadUrl)).status(), 404, 'A retained download URL also refuses revoked row access')
  await restrict(rule => rule)
  assert.equal((await read(range)).status, 206)
}

contract('FILE-001 BASE-ROLE-001', 'record attachment upload, inline preview, download and access revocation at 1440 and 390', async () => {
  const runtime = await recordsImportBrowserRuntime()
  let browser
  try {
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic', ...(executablePath ? ['--no-sandbox'] : [])], executablePath })
    let previous
    for (const width of [1440, 390]) {
      const record = await createRecord(runtime, width)
      const { people } = await fileStoreActors(runtime, record.appId)
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, isMobile: width === 390, hasTouch: width === 390 })
      try {
        await context.addCookies(browserCookies(runtime.cookie, runtime.origin))
        const page = await context.newPage()
        await uploadFiles(page, record)
        await context.clearCookies()
        await context.addCookies(browserCookies(people.reader.cookie, runtime.origin))
        await page.goto(record.pageUrl)
        const urls = new Map()
        for (const fixture of fixtures) urls.set(fixture.mimeType, await checkPreview(page, fixture))
        const video = urls.get('video/webm')
        await checkAuthority(runtime, page, record, people.reader, video, previous?.reader, previous?.video)
        previous = { reader: people.reader, video }
      } finally { await context.close() }
    }
  } finally {
    await browser?.close()
    await runtime.close()
  }
})
