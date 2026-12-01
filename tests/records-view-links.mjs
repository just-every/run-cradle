import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { contract } from './contract.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { savedViewLinksFixture } from './helpers/saved-view-links-fixture.mjs'
import { displayAction } from './helpers/records-table-tools.mjs'
import { parseCsv } from '../src/domains/portability/csv.ts'

contract('PERM-006', 'saved view links enforce their live row, column, password, expiry and revocation boundaries in the Worker', async () => {
  const h = await recordsBrowserRuntime(0)
  let browser
  try {
    const f = await savedViewLinksFixture(h)
    const { origin } = h, fieldIds = [f.amount.id, f.title.id]
    const signedOut = (url, options) => fetch(url, { redirect: 'manual', ...options })
    const csv = (url, cookie) => signedOut(url + '/csv', { headers: cookie ? { cookie } : {} })
    const usePassword = (url, password) => signedOut(url + '/unlock', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ password }),
    })
    const other = await f.otherOperator()
    assert.equal((await signedOut(origin + f.manager)).status, 401)
    assert.equal((await f.operator(f.manager, { fieldIds: [f.internal.id] })).status, 400)
    assert.equal((await f.operator(f.manager, { fieldIds, expiresAt: new Date(Date.now() - 1000).toISOString() })).status, 400)
    const otherView = await (await fetch(`${origin}/api/v1/views/${f.view.id}`, { headers: other })).json()
    assert.equal(otherView.data.access.canEdit, true)
    assert.equal(otherView.data.access.canShare, false)
    assert.equal((await fetch(origin + f.manager, { headers: other })).status, 403)
    assert.equal((await fetch(origin + f.manager, { method: 'POST', headers: other, body: JSON.stringify({ fieldIds }) })).status, 403)

    const defaultLink = await f.publish({ fieldIds })
    const open = await signedOut(defaultLink.url)
    assert.equal(open.status, 200)
    assert.match(open.headers.get('cache-control'), /no-store/)
    assert.equal(open.headers.get('referrer-policy'), 'no-referrer')
    const defaultBody = await open.text()
    assert.match(defaultBody, /Acme &lt;Warehouse&gt;/)
    assert.match(defaultBody, /READ_WITHOUT_EXPORT/)
    assert.doesNotMatch(defaultBody, /Download CSV|Deselect this note|Hidden invoice value|OMIT_VIEW_FILTER|OMIT_ISSUER_SCOPE/)
    assert.equal((await csv(defaultLink.url)).status, 403)
    assert.equal((await fetch(origin + f.manager + '/' + defaultLink.id, { method: 'DELETE', headers: other })).status, 403)
    const secret = new URL(defaultLink.url).pathname.split('/').at(-1)
    assert.equal((await signedOut(origin + '/api/v1/apps', { headers: { authorization: 'Bearer ' + secret } })).status, 401)

    const password = crypto.randomUUID()
    const protectedLink = await f.publish({ fieldIds, password, allowCsv: true })
    const locked = await signedOut(protectedLink.url)
    assert.equal(locked.status, 401)
    assert.doesNotMatch(await locked.text(), /Dispatch schedule|Acme|Amount/)
    assert.equal((await csv(protectedLink.url)).status, 401)
    const wrong = await usePassword(protectedLink.url, 'incorrect')
    assert.equal(wrong.status, 401)
    assert.equal(wrong.headers.has('set-cookie'), false)
    const unlock = await usePassword(protectedLink.url, password)
    assert.equal(unlock.status, 204)
    const setCookie = unlock.headers.get('set-cookie')
    assert.ok(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Lax'))
    assert.ok(setCookie.includes('Path=' + new URL(protectedLink.url).pathname))
    const grant = setCookie.split(';')[0]
    const page = await signedOut(protectedLink.url, { headers: { cookie: grant } })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /<th scope="col">Amount<\/th><th scope="col">Order<\/th>/)
    assert.match(html, /<td>2<\/td><td>Acme &lt;Warehouse&gt;<\/td>/)
    assert.match(html, /Download CSV/)
    assert.doesNotMatch(html, /Dispatch flag|Region|Owner notes|Internal cost|Deselect this note|Hidden invoice value|OMIT_|READ_WITHOUT_EXPORT|On the second page/)
    const cursor = html.match(/\?cursor=([A-Za-z0-9_.-]+)/)?.[1]
    assert.ok(cursor)
    const second = await signedOut(protectedLink.url + '?cursor=' + cursor, { headers: { cookie: grant } })
    assert.equal(second.status, 200)
    assert.match(await second.text(), /On the second page/)
    const exported = await csv(protectedLink.url, grant)
    assert.equal(exported.status, 200)
    const { headers, rows } = parseCsv(new Uint8Array(await exported.arrayBuffer()))
    assert.deepEqual(headers, ['Amount', 'Order'])
    assert.deepEqual(rows, [['2', 'Acme <Warehouse>'], ...Array.from({ length: 49 }, (_, n) => [String(n + 5), `Dispatch order ${n + 5}`]), ['54', 'On the second page']])

    await f.command('record.patch', { ref: f.original.ref, changes: { [f.title.id]: 'Updated in the workspace' } }, [{ ref: f.original.ref, version: f.original.version }])
    assert.match(await (await signedOut(protectedLink.url, { headers: { cookie: grant } })).text(), /Updated in the workspace/)
    assert.match(await (await csv(protectedLink.url, grant)).text(), /Updated in the workspace/)

    const deadline = new Date(Date.now() + 300_000).toISOString()
    const expiring = await f.publish({ fieldIds, expiresAt: deadline, allowCsv: true })
    const listing = await f.operator(f.manager)
    assert.equal(listing.status, 200)
    const list = await listing.text()
    assert.ok(list.includes(deadline))
    assert.ok(!list.includes(secret) && !list.includes(password))
    assert.equal((await signedOut(expiring.url)).status, 200)
    await h.db.prepare('UPDATE authority_credentials SET expires_at=? WHERE id=?').bind(Date.now() - 1, expiring.id).run()
    assert.equal((await signedOut(expiring.url)).status, 404)
    assert.equal((await csv(expiring.url)).status, 404)

    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?
      { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) })
    const owner = await browser.newContext(), visitor = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const [cookieName, ...cookieValue] = h.cookie.split('=')
    await owner.addCookies([{ name: cookieName, value: cookieValue.join('='), url: origin }])
    const settings = await owner.newPage()
    await settings.goto(`${origin}/app/records/${f.appId}/${f.entityId}`)
    await displayAction(settings, 'Dispatch schedule')
    await settings.getByRole('button', { name: 'Share view', exact: true }).click()
    const toggle = settings.getByLabel('Allow viewers to copy data and download CSV')
    assert.equal(await toggle.isChecked(), false)
    await settings.getByRole('checkbox', { name: 'Owner notes' }).uncheck()
    await settings.getByLabel('Password (optional)').fill(password)
    await settings.getByRole('button', { name: 'Publish link' }).click()
    const issued = settings.getByLabel('Share URL (shown once)')
    await issued.waitFor()
    const visitorPage = await visitor.newPage()
    const visitorStatus = (await visitorPage.goto(await issued.inputValue()))?.status()
    assert.equal(visitorStatus, 401)
    await visitorPage.getByLabel('Password', { exact: true }).fill('incorrect')
    await visitorPage.getByRole('button', { name: 'Open view' }).click()
    await visitorPage.getByRole('alert').filter({ hasText: 'Incorrect password.' }).waitFor()
    await visitorPage.getByLabel('Password', { exact: true }).fill(password)
    await visitorPage.getByRole('button', { name: 'Open view' }).click()
    await visitorPage.getByRole('columnheader', { name: 'Order' }).waitFor()
    assert.equal(await visitorPage.getByRole('link', { name: 'Download CSV' }).count(), 0)
    assert.equal(await visitorPage.getByRole('columnheader', { name: 'Owner notes' }).count(), 0)
    const revoke = settings.getByRole('button', { name: 'Revoke link' }).first()
    await revoke.click()
    await settings.getByText('Revoked', { exact: true }).waitFor()
    assert.equal((await visitorPage.reload())?.status(), 404)

    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await f.operator(f.manager + '/' + protectedLink.id, undefined, 'DELETE')).status, 200)
    }
    assert.equal((await signedOut(protectedLink.url, { headers: { cookie: grant } })).status, 404)
    assert.equal((await csv(protectedLink.url, grant)).status, 404)
    assert.equal((await usePassword(protectedLink.url, password)).status, 404)
    const audits = (await h.db.prepare("SELECT action,COUNT(*) AS count FROM operation_audit WHERE app_id=? AND action LIKE 'view.share.%' GROUP BY action ORDER BY action").bind(f.appId).all()).results
    assert.deepEqual(audits, [{ action: 'view.share.issue', count: 4 }, { action: 'view.share.revoke', count: 2 }])

    await f.command('view.save', { id: f.view.id, view: { ...f.definition, filter: { kind: 'all', conditions: [] } } },
      [...f.expectedSchema, { ref: { appId: f.appId, entityId: '00000000000000000000000002', recordId: f.view.id }, version: f.view.version }])
    assert.equal((await signedOut(defaultLink.url)).status, 404)
  } finally {
    await browser?.close()
    await h.close()
  }
})
