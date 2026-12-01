import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { contract } from './contract.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { savedViewLinksFixture } from './helpers/saved-view-links-fixture.mjs'
import { displayAction } from './helpers/records-table-tools.mjs'
import { parseCsv } from '../src/domains/portability/csv.ts'
import seed from '../seed.json' with { type: 'json' }

contract('PERM-006', 'saved view links enforce their live row, column, password, expiry and revocation boundaries in the Worker', async () => {
  const h = await recordsBrowserRuntime(0)
  let browser
  try {
    const f = await savedViewLinksFixture(h)
    const { origin } = h, fieldIds = [f.amount.id, f.title.id]
    const signedOut = (url, options) => fetch(url, { redirect: 'manual', ...options })
    const authorized = (url, grant) => signedOut(url, { headers: grant ? { authorization: 'Bearer ' + grant } : {} })
    const csv = (url, grant) => authorized(url + '/csv', grant)
    const usePassword = (url, password) => signedOut(url + '/unlock', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ password }),
    })
    const other = await f.otherOperator()
    await f.narrowIssuerScope()
    assert.equal((await signedOut(origin + f.manager)).status, 401)
    assert.equal((await f.operator(f.manager, { fieldIds: [f.internal.id] })).status, 400)
    assert.equal((await f.operator(f.manager, { fieldIds, expiresAt: new Date(Date.now() - 1000).toISOString() })).status, 400)
    const otherView = await (await fetch(`${origin}/api/v1/views/${f.view.id}`, { headers: other })).json()
    assert.equal(otherView.data.access.canEdit, true)
    assert.equal(otherView.data.access.canShare, false)
    assert.equal((await fetch(origin + f.manager, { headers: other })).status, 403)
    assert.equal((await fetch(origin + f.manager, { method: 'POST', headers: other, body: JSON.stringify({ fieldIds }) })).status, 403)

    assert.equal((await fetch(origin + f.manager, { method: 'POST', headers: { cookie: h.cookie, origin,
      'content-type': 'application/json' }, body: JSON.stringify({ fieldIds }) })).status, 403)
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
    const stored = await h.db.prepare('SELECT token_hash,scopes_json FROM authority_credentials WHERE id=?').bind(protectedLink.id).first()
    const protectedSecret = new URL(protectedLink.url).pathname.split('/').at(-1)
    assert.ok(stored.token_hash !== protectedSecret && !stored.scopes_json.includes(password))
    const locked = await signedOut(protectedLink.url)
    assert.equal(locked.status, 401)
    assert.doesNotMatch(await locked.text(), /Dispatch schedule|Acme|Amount/)
    assert.equal((await csv(protectedLink.url)).status, 401)
    assert.equal((await signedOut(protectedLink.url + '/data')).status, 401)
    const wrong = await usePassword(protectedLink.url, 'incorrect')
    assert.equal(wrong.status, 401)
    assert.equal(wrong.headers.has('set-cookie'), false)
    const unlock = await usePassword(protectedLink.url, password)
    assert.equal(unlock.status, 200)
    assert.equal(unlock.headers.has('set-cookie'), false)
    assert.match(unlock.headers.get('cache-control'), /no-store/)
    const { grant } = await unlock.json()
    const page = await authorized(protectedLink.url, grant)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /<th scope="col">Amount<\/th><th scope="col">Order<\/th>/)
    assert.match(html, /<td>2<\/td><td>Acme &lt;Warehouse&gt;<\/td>/)
    assert.match(html, /Download CSV/)
    assert.doesNotMatch(html, /Dispatch flag|Region|Owner notes|Internal cost|Deselect this note|Hidden invoice value|OMIT_|READ_WITHOUT_EXPORT|On the second page/)
    const cursor = html.match(/\?cursor=([A-Za-z0-9_.-]+)/)?.[1]
    assert.ok(cursor)
    const second = await authorized(protectedLink.url + '?cursor=' + cursor, grant)
    assert.equal(second.status, 200)
    assert.match(await second.text(), /On the second page/)
    assert.equal((await signedOut(defaultLink.url + '?cursor=' + cursor)).status, 409)
    const exported = await csv(protectedLink.url, grant)
    assert.equal(exported.status, 200)
    const { headers, rows } = parseCsv(new Uint8Array(await exported.arrayBuffer()))
    assert.deepEqual(headers, ['Amount', 'Order'])
    assert.deepEqual(rows, [['2', 'Acme <Warehouse>'], ...Array.from({ length: 49 }, (_, n) => [String(n + 5), `Dispatch order ${n + 5}`]), ['54', 'On the second page']])

    await f.command('record.patch', { ref: f.original.ref, changes: { [f.title.id]: 'Updated in the workspace' } }, [{ ref: f.original.ref, version: f.original.version }])
    assert.match(await (await authorized(protectedLink.url, grant)).text(), /Updated in the workspace/)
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
    const visitorUrl = await issued.inputValue()
    assert.equal((await authorized(visitorUrl + '/data', grant)).status, 401)
    const visitorStatus = (await visitorPage.goto(visitorUrl))?.status()
    assert.equal(visitorStatus, 401)
    await visitorPage.getByLabel('Password', { exact: true }).fill('incorrect')
    await visitorPage.getByRole('button', { name: 'Open view' }).click()
    await visitorPage.getByRole('alert').filter({ hasText: 'Incorrect password.' }).waitFor()
    await visitorPage.getByLabel('Password', { exact: true }).fill(password)
    await visitorPage.getByRole('button', { name: 'Open view' }).click()
    await visitorPage.getByRole('columnheader', { name: 'Order' }).waitFor()
    assert.equal(await visitorPage.getByText('Download CSV', { exact: true }).count(), 0)
    assert.equal(await visitorPage.getByRole('columnheader', { name: 'Owner notes' }).count(), 0)
    assert.deepEqual(await visitor.cookies(), [])

    const exportPage = await visitor.newPage()
    await exportPage.goto(protectedLink.url)
    await exportPage.getByLabel('Password', { exact: true }).fill(password)
    await exportPage.getByRole('button', { name: 'Open view' }).click()
    await exportPage.getByRole('button', { name: 'Next page' }).click()
    await exportPage.getByRole('cell', { name: 'On the second page' }).waitFor()
    await exportPage.getByRole('button', { name: 'First page' }).click()
    await exportPage.getByRole('cell', { name: 'Updated in the workspace' }).waitFor()
    const [download] = await Promise.all([
      exportPage.waitForEvent('download'), exportPage.getByRole('button', { name: 'Download CSV' }).click(),
    ])
    assert.equal(download.suggestedFilename(), 'shared-view.csv')
    assert.equal(await download.failure(), null)
    assert.deepEqual(await visitor.cookies(), [])
    assert.equal((await exportPage.reload())?.status(), 401)
    const revoke = settings.getByRole('button', { name: 'Revoke link' }).first()
    await revoke.click()
    await settings.getByText('Revoked', { exact: true }).waitFor()
    assert.equal((await visitorPage.reload())?.status(), 404)

    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await f.operator(f.manager + '/' + protectedLink.id, undefined, 'DELETE')).status, 200)
    }
    assert.equal((await authorized(protectedLink.url, grant)).status, 404)
    assert.equal((await authorized(protectedLink.url + '/data', grant)).status, 404)
    assert.equal((await csv(protectedLink.url, grant)).status, 404)
    assert.equal((await usePassword(protectedLink.url, password)).status, 404)
    const auditResponse = await f.operator('/api/v1/launch/admin-audit?base=' + f.appId)
    assert.equal(auditResponse.status, 200)
    const audit = await auditResponse.text()
    assert.ok(!audit.includes(password) && !audit.includes(protectedSecret))
    const events = JSON.parse(audit).data.items.map(item => item.action)
    assert.equal(events.filter(action => action === 'view.share.issue').length, 4)
    assert.equal(events.filter(action => action === 'view.share.revoke').length, 2)

    const linkedFields = [f.partners.id, f.names.id, f.privateNotes.id]
    const linkedRead = await f.publish({ fieldIds: linkedFields })
    const linkedReadPage = await signedOut(linkedRead.url)
    assert.equal(linkedReadPage.status, 200)
    const linkedReadBody = await linkedReadPage.text()
    assert.match(linkedReadBody, /<td>2 linked<\/td>/)
    assert.match(linkedReadBody, /READ_ONLY_PARTNER_ROW/)
    assert.match(linkedReadBody, /READ_ONLY_PARTNER_NOTE/)

    const linkedExport = await f.publish({ fieldIds: linkedFields, allowCsv: true })
    const linkedPage = await signedOut(linkedExport.url)
    assert.equal(linkedPage.status, 200)
    const linkedBody = await linkedPage.text()
    assert.ok(linkedBody.includes('<td>1 linked</td>'), 'The shared page counts only exportable target rows')
    assert.match(linkedBody, /Exportable partner/)
    assert.ok(!/READ_ONLY_PARTNER_|Another read-only note/.test(linkedBody), 'The shared page excludes read-only target rows and fields')
    const linkedCsv = await csv(linkedExport.url)
    assert.equal(linkedCsv.status, 200)
    const linkedData = parseCsv(new Uint8Array(await linkedCsv.arrayBuffer()))
    assert.deepEqual(linkedData.headers, ['Partners', 'Partner names', 'Partner details'])
    assert.deepEqual(linkedData.rows[0], ['1 linked', '["Exportable partner"]', ''])
    assert.doesNotMatch(JSON.stringify(linkedData.rows), /READ_ONLY_PARTNER_|Another read-only note/)

    await f.command('view.save', { id: f.view.id, view: { ...f.definition, filter: { kind: 'all', conditions: [] } } },
      [...f.expectedSchema, { ref: { appId: f.appId, entityId: '00000000000000000000000002', recordId: f.view.id }, version: f.view.version }])
    assert.equal((await signedOut(defaultLink.url)).status, 404)
    const revisedLink = await f.publish({ fieldIds, allowCsv: true })
    assert.equal((await signedOut(revisedLink.url)).status, 200)
    await f.changeTableDefinition()
    assert.equal((await signedOut(revisedLink.url)).status, 404)
    assert.equal((await csv(revisedLink.url)).status, 404)
    const currentLink = await f.publish({ fieldIds, allowCsv: true })
    assert.equal((await signedOut(currentLink.url)).status, 200)
    await h.db.prepare("UPDATE authority_memberships SET state='revoked',version=version+1 WHERE app_id=? AND principal_id=(SELECT principal_id FROM authority_credentials WHERE id=?)")
      .bind(f.appId, currentLink.id).run()
    assert.equal((await signedOut(currentLink.url)).status, 404)
    assert.equal((await csv(currentLink.url)).status, 404)

    const limit = seed.limits.publicRequestsPerIpPerMinute['/shared/views/']
    const malformedDocument = origin + '/shared/views/invalid'
    const malformedData = revisedLink.url + '/data?cursor=invalid'
    const malformedUnlock = () => signedOut(revisedLink.url + '/unlock', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    assert.equal((await signedOut(malformedDocument)).status, 404)
    assert.equal((await signedOut(malformedData)).status, 400)
    assert.equal((await malformedUnlock()).status, 400)
    let status
    for (let attempt = 0; attempt <= limit; attempt++) {
      status = (await csv(revisedLink.url)).status
      if (status === 429) break
      assert.equal(status, 404)
    }
    assert.equal(status, 429)
    const limited = await Promise.all([signedOut(revisedLink.url), signedOut(revisedLink.url + '/data'),
      usePassword(revisedLink.url, password), signedOut(malformedDocument), signedOut(malformedData), malformedUnlock()])
    assert.deepEqual(limited.map(response => response.status), [429, 429, 429, 429, 429, 429])
  } finally {
    await browser?.close()
    await h.close()
  }
})
