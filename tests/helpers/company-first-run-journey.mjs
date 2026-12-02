import assert from 'node:assert/strict'
import { launchBaseAuthorityRuntime } from './launch-base-authority-runtime.mjs'
import { createUlid } from '../../src/core/shared/ids.ts'
import { RECORD_FORM_ENTITY_ID, RECORD_SCHEMA_ENTITY_ID } from '../../src/domains/records/contracts.ts'

export async function companyInstallation() {
  const { applyCompanyFirstRun } = await import('../../src/core/platform/company-first-run.server.ts')
  const configuration = { WORKSPACE_NAME: 'Cedar Cycle', WORKSPACE_TIMEZONE: 'America/Denver', WORKSPACE_CURRENCY: 'USD' }
  const h = await launchBaseAuthorityRuntime({ configuration })
  try {
    const company = {
      name: 'Cedar Cycle',
      currency: 'BHD',
      about: 'Bikes & <repairs>',
      email: 'service%desk@example.test',
      website: 'https://example.test/contact',
      offers: [
        { name: 'Tune-up', price: 95.125, minutes: 60 },
        { name: 'Tune-up', description: 'For tandem bicycles', price: 135 },
        ...Array.from({ length: 48 }, (_, index) => ({ name: `Repair ${index + 1}` })),
      ],
      people: [{ name: 'Private person' }],
    }
    const { readCompany } = await import('../../node_modules/@runeditrun/rer/cli/company.mjs')
    assert.equal(readCompany(company).email, company.email)
    const stage = content => applyCompanyFirstRun({ DB: h.db }, content)
    await assert.rejects(
      stage({ currency: 'JPY', offers: [{ name: 'Fractional quote', price: 95.125 }] }),
      /JPY.*whole/,
    )
    assert.equal(await h.db.prepare('SELECT 1 FROM cradle_company_start').first(), null)
    await Promise.all([stage(company), stage(company)])
    const unclaimed = await (await h.request('/')).text()
    assert.match(unclaimed, /Finish setup/)
    assert.doesNotMatch(unclaimed, /service%desk@example\.test/)

    const { cookie } = await h.bootstrap()
    const headers = { cookie }
    const { csrfToken } = await (await h.request('/auth/csrf', { headers })).json()
    const writes = { ...headers, 'x-csrf-token': csrfToken }
    const home = await h.request('/')
    assert.equal(home.status, 200)
    assert.match(home.headers.get('cache-control'), /no-store/)
    assert.equal(home.headers.has('set-cookie'), false)
    const html = await home.text()
    assert.match(html, /<h1>Cedar Cycle<\/h1>/)
    assert.match(html, /Bikes &amp; &lt;repairs&gt;/)
    assert.match(html, /href="https:\/\/example\.test\/contact"/)
    assert.match(html, /href="mailto:service%25desk@example\.test"/)
    assert.match(html, /href="\/signin">Staff sign in/)
    assert.doesNotMatch(html, /Private person|Tune-up|owner@example|<script/)
    assert.equal((await h.request('/api/v1/apps')).status, 401)
    assert.equal((await h.request('/', { method: 'HEAD' })).status, 200)
    assert.equal((await h.request('/', { method: 'POST' })).status, 405)

    const data = async response => {
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json()).data
    }
    const readBase = async recordCount => {
      const { items } = await data(await h.request('/api/v1/apps', { headers }))
      const bases = items.filter(base => base.name === 'Customer requests')
      assert.equal(bases.length, 1)
      assert.equal(bases[0].tableCount, 2)
      assert.equal(bases[0].recordCount, recordCount)
      return bases[0]
    }
    const base = await readBase(company.offers.length)
    const entities = await data(await h.request(`/api/v1/apps/${base.id}/entities`, { headers }))
    const catalogue = entities.items.find(table => table.label === 'Offerings')
    const price = catalogue.fields.find(field => field.label === 'Price')
    const name = catalogue.fields.find(field => field.label === 'Offering')
    assert.equal(price.type, 'money')
    const query = tableId => `/api/v1/apps/${base.id}/entities/${tableId}/query`
    const readOffers = async () => (await data(await h.post(query(catalogue.id), { limit: 50 }, writes))).items
    const offers = await readOffers()
    assert.deepEqual(offers.map(row => row.fields[name.id].value).sort(), company.offers.map(offer => offer.name).sort())
    const readPrices = rows => rows.map(row => row.fields[price.id].value).filter(value => value !== null)
      .sort((a, b) => Number(a.minor) - Number(b.minor))
    const prices = [
      { minor: '95125', currency: 'BHD', scale: 3 },
      { minor: '135000', currency: 'BHD', scale: 3 },
    ]
    assert.deepEqual(readPrices(offers), prices)

    const forms = await data(await h.request(`/api/v1/apps/${base.id}/forms`, { headers }))
    assert.equal(forms.items.length, 1)
    const [form] = forms.items
    assert.equal(form.authenticated, true)
    const title = form.fields.find(field => field.label === 'Request')
    const offering = form.fields.find(field => field.label === 'Offering')
    const link = offers.find(row => row.fields[price.id].value?.minor === '95125').ref
    const input = {
      commandId: createUlid(),
      expected: [
        { ref: { appId: base.id, entityId: RECORD_FORM_ENTITY_ID, recordId: form.id }, version: form.version },
        { ref: { appId: base.id, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: form.entityId }, version: form.schema.version },
      ],
      input: {
        appId: base.id, entityId: form.entityId, formId: form.id,
        values: { [title.fieldId]: 'Follow-up for a tune-up', [offering.fieldId]: link },
      },
    }
    assert.equal((await h.request(`/api/v1/forms/${form.id}`)).status, 401)
    assert.equal((await h.post(query(catalogue.id), {})).status, 401)
    assert.equal((await h.post('/api/v1/commands/form.submit', input)).status, 401)
    const submit = () => h.post('/api/v1/commands/form.submit', input, writes)
    const receipt = await data(await submit())
    assert.equal(receipt.state, 'committed')
    assert.deepEqual((await data(await submit())).value.ref, receipt.value.ref)
    const readRequests = async () => (await data(await h.post(query(form.entityId), {}, writes))).items
    const [request] = await readRequests()
    assert.equal(request.fields[title.fieldId].value, 'Follow-up for a tune-up')
    assert.deepEqual(request.fields[offering.fieldId].value, link)
    assert.equal((await h.request('/', { headers })).headers.get('location'), '/app')
    const stageRow = await h.db.prepare('SELECT * FROM cradle_company_start').first()
    await stage({ ...company, about: 'Do not replace' })
    const { version } = await data(await h.request('/api/v1/settings', { headers }))
    await data(await h.post('/api/v1/commands/settings.update', {
      commandId: createUlid(), expected: [], input: { version, changes: { workspaceName: 'Cedar Cycle Workshop', currency: 'JPY' } },
    }, writes))
    await h.reconfigure(configuration)
    assert.deepEqual(await h.db.prepare('SELECT * FROM cradle_company_start').first(), stageRow)
    assert.equal((await h.db.prepare("SELECT count(*) AS count FROM operation_audit WHERE action='installation.company.stage'").first()).count, 1)
    assert.equal((await readBase(company.offers.length + 1)).id, base.id)
    assert.deepEqual(readPrices(await readOffers()), prices)
    assert.deepEqual((await readRequests()).map(row => row.ref), [request.ref])
    assert.match(await (await h.request('/')).text(), /Cedar Cycle Workshop/)
  } finally { await h.close() }
}
