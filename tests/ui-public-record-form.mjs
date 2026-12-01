import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { contract } from './contract.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { tableAction } from './helpers/records-table-tools.mjs'
import { createUlid } from '../src/core/shared/ids.ts'
import { newField } from '../src/ui/records/schema/templates.ts'
import { RECORD_SCHEMA_ENTITY_ID } from '../src/domains/records/contracts.ts'

const command = (input, expected = []) => ({ commandId: createUlid(), input, expected })
const challengeAction = 'public_record_form'
const cloudflare = 'https://challenges.cloudflare.com'
const endpoint = link => '/api/v1/public-forms/' + new URL(link).pathname.split('/').at(-1)

function turnstileFixture() {
  const siteKey = randomUUID(), secret = randomUUID()
  const used = new Set()
  let checks = 0, nextCheck
  return {
    bindings: { TURNSTILE_SITE_KEY: siteKey, TURNSTILE_SECRET_KEY: secret },
    checks: () => checks,
    hold() {
      const entered = Promise.withResolvers(), release = Promise.withResolvers()
      nextCheck = { entered, release }
      return { entered: entered.promise, release: release.resolve }
    },
    async networkEdge(request) {
      if (request.url !== cloudflare + '/turnstile/v0/siteverify' || request.method !== 'POST') return new Response(null, { status: 404 })
      const data = new URLSearchParams(await request.text())
      const answer = data.get('response')
      checks++
      if (nextCheck) {
        const { entered, release } = nextCheck
        nextCheck = undefined
        entered.resolve()
        await release.promise
      }
      const success = data.get('secret') === secret && /^[a-f\d-]{36}$/.test(answer ?? '') && !used.has(answer)
      used.add(answer)
      return Response.json({ success, action: challengeAction, hostname: '127.0.0.1' })
    },
    async install(context) {
      await context.route(cloudflare + '/turnstile/v0/api.js?render=explicit', route => route.fulfill({
        contentType: 'application/javascript',
        body: `window.turnstile = {
          render(node, options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Complete verification';
            button.onclick = () => options.callback(crypto.randomUUID());
            node.appendChild(button);
            this.node = node;
            return 'fixture-widget';
          },
          remove() { this.node?.replaceChildren(); }
        }`,
      }))
    },
  }
}

async function inBrowser(page, path, values, { challenge, responseId = createUlid(), ip } = {}) {
  return page.evaluate(async ({ path, values, challenge, responseId, ip }) => {
    const response = await fetch(path, {
      method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', ...(ip ? { 'cf-connecting-ip': ip } : {}) },
      body: JSON.stringify({ responseId, challenge: challenge ?? crypto.randomUUID(), values }),
    })
    return response.status
  }, { path, values, challenge, responseId, ip })
}

contract('FORM-001', 'public intake accepts one prefilled response and refuses hidden fields, excess attempts and retired links', async () => {
  const turnstile = turnstileFixture()
  let h, browser, inFlight
  try {
    h = await recordsBrowserRuntime(0, { bindings: turnstile.bindings, networkEdge: turnstile.networkEdge })
    async function ownerCall(path, input) {
      const headers = { cookie: h.cookie }
      if (input !== undefined) {
        const csrf = await (await fetch(h.origin + '/auth/csrf', { headers })).json()
        Object.assign(headers, { origin: h.origin, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken })
      }
      const response = await fetch(h.origin + path, { headers, signal: AbortSignal.timeout(15000), ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) }) })
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      return body.data
    }
    const appId = createUlid(), entityId = createUlid()
    const subject = newField('Request'), delivery = newField('Delivery', 'boolean')
    const address = newField('Delivery address'), internal = newField('Internal note')
    subject.required = true
    internal.defaultValue = 'Internal operator default'
    const schemaPath = `/api/v1/apps/${appId}/entities/${entityId}`
    const fields = [subject, delivery, address, internal]
    const preview = await ownerCall('/api/v1/records/schema-preview', {
      appId, name: 'Company intake', tables: [{ id: entityId, label: 'Requests', primaryFieldId: subject.id, fields }],
    })
    await ownerCall('/api/v1/commands/release.adopt', command({ kind: 'manual_schema', previewId: preview.id }))
    const schema = await ownerCall(schemaPath)
    const title = 'Company request'
    const saved = (await ownerCall('/api/v1/commands/form.save', command({
      form: { appId, entityId, title, authenticated: true, submitAction: 'record.create', fields: [
        { fieldId: subject.id, label: subject.label, help: 'Enter your order reference.', required: true },
        { fieldId: delivery.id, label: delivery.label, help: '', required: false },
        { fieldId: address.id, label: address.label, help: '', required: false,
          showWhen: { kind: 'condition', fieldId: delivery.id, op: 'eq', value: true } },
      ] },
    }, [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId }, version: schema.version }]))).value

    browser = await chromium.launch({ headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) })
    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const at = h.cookie.indexOf('=')
    await ownerContext.addCookies([{ name: h.cookie.slice(0, at), value: h.cookie.slice(at + 1), url: h.origin }])
    const owner = await ownerContext.newPage()
    owner.setDefaultTimeout(15000)
    await owner.goto(`${h.origin}/app/records/${appId}/${entityId}`)
    await tableAction(owner, 'Forms')
    const card = owner.getByRole('article').filter({ has: owner.getByRole('heading', { name: title, exact: true }) })
    const openLink = card.getByRole('link', { name: 'Open public form' })
    await card.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(openLink).toBeVisible()
    const original = await openLink.getAttribute('href')
    assert.ok(original?.startsWith(h.origin + '/forms/'))
    const originalApi = endpoint(original)
    assert.equal((await fetch(h.origin + `/api/v1/forms/${saved.id}/public-link`)).status, 401)
    const publicContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await turnstile.install(publicContext)
    const visitor = await publicContext.newPage()
    visitor.setDefaultTimeout(15000)
    const prefill = new URL(original)
    prefill.search = new URLSearchParams({ 'prefill_Request': 'Order 1042', 'prefill_Delivery': 'false',
      'prefill_Delivery address': 'Hidden answer', [`prefill_${internal.id}`]: 'Forged internal value' }).toString()
    const document = await visitor.goto(prefill.href)
    assert.equal(document.status(), 200)
    assert.match(document.headers()['cache-control'], /no-store/)
    assert.equal(document.headers()['referrer-policy'], 'no-referrer')
    assert.equal((await publicContext.cookies()).length, 0)
    await expect(visitor.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(visitor.getByLabel('Request *', { exact: true })).toHaveValue('Order 1042')
    await expect(visitor.getByText('Enter your order reference.')).toBeVisible()
    assert.equal(await visitor.getByLabel('Delivery address', { exact: true }).count(), 0)
    assert.equal(await visitor.getByText('Internal note', { exact: true }).count(), 0)
    assert.equal((await publicContext.request.get(h.origin + schemaPath)).status(), 401)
    await expect(visitor.getByRole('button', { name: 'Submit', exact: true })).toBeDisabled()

    const answers = { [subject.id]: 'Order 1042', [delivery.id]: false }
    assert.equal(await inBrowser(visitor, originalApi, answers, { challenge: 'refused' }), 403)
    assert.equal(await inBrowser(visitor, originalApi, { ...answers, [address.id]: 'Forged conditional value' }), 400)
    assert.equal(await inBrowser(visitor, originalApi, { ...answers, [internal.id]: 'Forged internal value' }), 400)
    const rows = async () => (await ownerCall(schemaPath + '/query', {})).items
    assert.equal((await rows()).length, 0)

    await visitor.getByRole('button', { name: 'Complete verification' }).click()
    const submitted = visitor.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === originalApi)
    await visitor.getByRole('button', { name: 'Submit', exact: true }).click()
    const response = await submitted
    assert.equal(response.status(), 200)
    await expect(visitor.getByRole('status')).toHaveText('Thank you. Your response was received.')
    const { responseId } = response.request().postDataJSON()
    assert.equal(await inBrowser(visitor, originalApi, answers, { responseId }), 200)

    // Use a fresh bucket for the boundary check. Rejected attempts still consume it.
    const ip = '192.0.2.10', checks = turnstile.checks()
    let limited
    for (let attempt = 0; attempt < 8; attempt++) {
      limited = await inBrowser(visitor, originalApi, answers, { ip, challenge: 'refused' })
      if (limited === 429) break
      assert.equal(limited, 403)
    }
    assert.equal(limited, 429)
    assert.ok(turnstile.checks() - checks >= 5)
    assert.equal(await inBrowser(visitor, originalApi, answers, { ip }), 429)
    const records = await rows()
    assert.equal(records.length, 1)
    assert.equal(records[0].fields[subject.id].value, 'Order 1042')
    assert.equal(records[0].fields[address.id].value, null)
    assert.equal(records[0].fields[internal.id].value, null)

    inFlight = turnstile.hold()
    const crossingRotation = inBrowser(visitor, originalApi, { ...answers, [subject.id]: 'Too late' }, { ip: '192.0.2.11' })
    await Promise.race([inFlight.entered, crossingRotation.then(status => { throw Error(`Submission ended before verification: ${status}`) })])
    await card.getByRole('button', { name: 'Rotate', exact: true }).click()
    await expect(card.getByRole('status')).toHaveText('Public link replaced.')
    const rotated = await openLink.getAttribute('href')
    assert.ok(rotated && rotated !== original)
    inFlight.release()
    assert.equal(await crossingRotation, 404)
    assert.equal((await visitor.goto(original)).status(), 404)
    assert.equal(await inBrowser(visitor, originalApi, answers), 404)
    assert.equal((await visitor.goto(rotated)).status(), 200)
    await card.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(card.getByRole('status')).toHaveText('Public link closed.')
    assert.equal((await visitor.goto(rotated)).status(), 404)
    assert.equal(await inBrowser(visitor, endpoint(rotated), answers), 404)
    await card.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(card.getByRole('status')).toHaveText('Public link published.')
    const reopened = await openLink.getAttribute('href')
    assert.ok(reopened && reopened !== rotated)
    assert.equal((await visitor.goto(reopened)).status(), 200)
    assert.equal((await rows()).length, 1)
  } finally {
    inFlight?.release()
    await browser?.close()
    await h?.close()
  }
})
