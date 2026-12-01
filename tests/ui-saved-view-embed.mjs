import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from '@playwright/test'
import { contract } from './contract.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { displayAction } from './helpers/records-table-tools.mjs'
import { savedViewLinksFixture } from './helpers/saved-view-links-fixture.mjs'
import { browserCookies } from './helpers/session-cookies.mjs'

const noFraming = "frame-ancestors 'none'"

async function openBlockedFrame(page, host, policy) {
  const refusal = page.waitForEvent('console', {
    predicate: message => message.type() === 'error' && message.text().includes(policy),
    timeout: 10_000,
  })
  await Promise.all([page.goto(host), refusal])
  assert.equal(await page.frameLocator('iframe').getByRole('heading', { name: 'Dispatch schedule' }).count(), 0)
}

contract('FORM-003', 'an owner copies a scoped saved-view iframe that renders only on listed origins and stops on revocation', async () => {
  const h = await recordsBrowserRuntime(0)
  let browser, snippet = '', dataFrame = '', allowed
  const host = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end('<!doctype html><title>Dispatch portal</title>' + (
      request.url === '/nested' ? `<iframe src="${allowed}" title="Nested portal"></iframe>`
        : request.url === '/data' ? dataFrame : snippet
    ))
  })
  try {
    host.listen(0, '127.0.0.1')
    await once(host, 'listening')
    const { port } = host.address()
    allowed = `http://localhost:${port}`
    const refused = `http://127.0.0.1:${port}`
    const f = await savedViewLinksFixture(h)
    await f.narrowIssuerScope()
    const fieldIds = [f.title.id, f.amount.id]
    const olderLink = await f.publish({ fieldIds })
    for (const origin of [
      'https://*.example.test', 'https://portal.example.test/work', 'https://portal.example.test?',
      'https://portal.example.test#', 'https://user@portal.example.test', 'https://portal.example.test;invalid',
      'http://portal.example.test',
    ]) {
      assert.equal((await f.operator(f.manager, { fieldIds, embedOrigins: [origin] })).status, 400, origin)
    }
    assert.equal((await f.operator(f.manager, { fieldIds, embedOrigins: Array.from({ length: 21 }, (_, i) => `https://portal${i}.example.test`) })).status, 400)

    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    const owner = await browser.newContext()
    await owner.addCookies(browserCookies(h.cookie, h.origin))
    await owner.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: h.origin })
    const settings = await owner.newPage()
    await settings.goto(`${h.origin}/app/records/${f.appId}/${f.entityId}`)
    await displayAction(settings, 'Dispatch schedule')
    await settings.getByRole('button', { name: 'Share view', exact: true }).click()
    for (const name of ['Owner notes', 'Partners', 'Partner names', 'Partner details']) {
      await settings.getByRole('checkbox', { name, exact: true }).uncheck()
    }
    await settings.getByLabel('Allowed embed origins (optional)').fill(` ${allowed}/\n\n${allowed} `)
    await settings.getByRole('button', { name: 'Publish link' }).click()
    await settings.getByText(`Embeds allowed on ${allowed}`, { exact: true }).waitFor()
    const code = settings.getByLabel('Iframe embed code (shown once)')
    snippet = await code.inputValue()
    const oldLinkSettings = settings.getByRole('listitem').filter({ hasText: 'Embedding disabled' })
    await oldLinkSettings.getByRole('button', { name: 'Revoke link' }).click()
    await oldLinkSettings.getByText('Revoked', { exact: true }).waitFor()
    assert.equal((await fetch(olderLink.url)).status, 404)
    assert.ok(await code.inputValue() === snippet, 'Revoking an older link preserves the new iframe code')
    await settings.getByRole('button', { name: 'Copy embed code' }).click()
    await settings.getByRole('status').filter({ hasText: 'Embed code copied.' }).waitFor()
    assert.ok(await settings.evaluate(() => navigator.clipboard.readText()) === snippet)
    const url = await settings.getByLabel('Share URL (shown once)').inputValue()
    assert.ok(snippet.includes(`src="${url}"`))
    assert.match(snippet, /referrerpolicy="no-referrer"/)
    dataFrame = `<iframe src="${url}/data" title="Data"></iframe>`

    const visitor = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const portal = await visitor.newPage()
    await portal.goto(allowed)
    const view = portal.frameLocator('iframe[title="Shared Cradle view"]')
    await view.getByRole('heading', { name: 'Dispatch schedule' }).waitFor()
    assert.deepEqual(await view.getByRole('columnheader').allTextContents(), ['Order', 'Amount'])
    assert.deepEqual(await view.getByRole('cell').allTextContents(), [
      'Acme <Warehouse>', '2', 'READ_WITHOUT_EXPORT', '4',
      ...Array.from({ length: 48 }, (_, n) => [`Dispatch order ${n + 5}`, String(n + 5)]).flat(),
    ])
    assert.equal(await view.getByRole('link', { name: 'Download CSV' }).count(), 0)
    await view.getByRole('link', { name: 'Next page' }).click()
    await view.getByRole('cell', { name: 'On the second page' }).waitFor()
    assert.deepEqual(await view.getByRole('cell').allTextContents(), ['Dispatch order 53', '53', 'On the second page', '54'])
    await view.getByRole('link', { name: 'First page' }).click()
    const nextPage = view.getByRole('link', { name: 'Next page' })
    await nextPage.waitFor()
    await f.command('record.patch', { ref: f.original.ref, changes: { [f.title.id]: 'Updated order' } }, [{ ref: f.original.ref, version: f.original.version }])
    await nextPage.click()
    await view.getByRole('heading', { name: 'The shared view has changed' }).waitFor()
    await view.getByRole('link', { name: 'Return to the first page' }).click()
    await view.getByRole('cell', { name: 'Updated order' }).waitFor()
    assert.deepEqual(await visitor.cookies(), [])

    const blocked = await visitor.newPage()
    await openBlockedFrame(blocked, refused, `frame-ancestors ${allowed}`)
    await openBlockedFrame(blocked, refused + '/nested', `frame-ancestors ${allowed}`)
    await openBlockedFrame(blocked, refused + '/data', noFraming)

    await settings.getByRole('button', { name: 'Revoke link' }).click()
    const currentLinkSettings = settings.getByRole('listitem').filter({ hasText: `Embeds allowed on ${allowed}` })
    await currentLinkSettings.getByText('Revoked', { exact: true }).waitFor()
    assert.equal(await code.count(), 0)
    const revoked = await fetch(url)
    assert.equal(revoked.status, 404)
    assert.doesNotMatch(await revoked.text(), /Dispatch schedule|Updated order/)
    assert.equal((await fetch(url + '/data')).status, 404)
    await openBlockedFrame(portal, allowed, noFraming)

    const standalone = await f.publish({ fieldIds })
    // Credentials issued before embeds shipped have no embedOrigins key.
    await h.db.prepare("UPDATE authority_credentials SET scopes_json=json_remove(scopes_json,'$[0].embedOrigins') WHERE id=?").bind(standalone.id).run()
    const old = await fetch(standalone.url)
    assert.equal(old.status, 200)
    assert.match(old.headers.get('content-security-policy'), /frame-ancestors 'none'/)

    const password = crypto.randomUUID()
    const protectedLink = await f.publish({ fieldIds, embedOrigins: [allowed], password })
    snippet = `<iframe src="${protectedLink.url}" title="Protected shared view"></iframe>`
    await portal.reload()
    const protectedView = portal.frameLocator('iframe')
    await protectedView.getByLabel('Password', { exact: true }).fill(password)
    await protectedView.getByRole('button', { name: 'Open view' }).click()
    await protectedView.getByRole('cell', { name: 'Updated order', exact: true }).waitFor()
    assert.deepEqual(await visitor.cookies(), [])
  } finally {
    await browser?.close()
    if (host.listening) await new Promise((resolve, reject) => host.close(error => error ? reject(error) : resolve()))
    await h.close()
  }
})
