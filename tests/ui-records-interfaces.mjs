import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../src/core/shared/ids.ts'
import { contract } from './contract.mjs'
import { baseMenu } from './helpers/records-base-menu.mjs'
import { homeBases } from './helpers/records-browser-review.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { interfaceFixture } from './helpers/records-interface-fixture.mjs'

async function signIn(browser, origin, cookie, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } })
  const split = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }])
  return context.newPage()
}

contract('IFACE-001 RECORDS-006', 'Creators publish and restore interface versions under current policy and base export reports interface custody', async () => {
  const h = await recordsBrowserRuntime()
  let browser
  try {
    const f = await interfaceFixture(h)
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    const creator = await signIn(browser, h.origin, f.people.creator.cookie, 1440)
    const member = await signIn(browser, h.origin, f.people.member.cookie, 390)
    const outsider = await signIn(browser, h.origin, f.people.outsider.cookie, 390)
    const basePath = '/app/records/' + f.appId
    const index = basePath + '/interfaces'
    await creator.goto(h.origin + basePath + '/' + f.entityId)
    const menu = await baseMenu(creator)
    await menu.getByRole('link', { name: 'Interfaces', exact: true }).click()
    await creator.getByRole('button', { name: 'New interface page' }).click()
    await expect(creator.getByRole('heading', { name: 'Design interface' })).toBeVisible()
    await creator.getByLabel('Page title').fill('Purchasing desk')
    await creator.getByRole('checkbox', { name: /^Selected Member/ }).check()
    const firstTab = creator.getByRole('group', { name: 'Tab 1', exact: true })
    await firstTab.getByLabel('Tab name').fill('Receiving')
    await firstTab.getByLabel('Section title').fill('Open orders')
    await firstTab.getByLabel('Saved grid').selectOption(f.openGrid)
    await firstTab.getByRole('button', { name: 'Add section' }).click()
    const secondSection = firstTab.getByRole('group', { name: 'Section 2', exact: true })
    await secondSection.getByLabel('Section title').fill('Other orders')
    await secondSection.getByLabel('Saved grid').selectOption(f.allGrid)
    await secondSection.getByRole('checkbox', { name: 'Show record details' }).uncheck()
    await creator.getByRole('button', { name: 'Add tab', exact: true }).click()
    const secondTab = creator.getByRole('group', { name: 'Tab 2', exact: true })
    await secondTab.getByLabel('Tab name').fill('Archive')
    await secondTab.getByLabel('Section title').fill('Order archive')
    await secondTab.getByLabel('Saved grid').selectOption(f.allGrid)
    await creator.getByRole('button', { name: 'Publish version' }).click()
    await expect(creator.getByRole('heading', { name: 'Purchasing desk', exact: true })).toBeVisible()
    const path = new URL(creator.url()).pathname
    assert.match(path, new RegExp('^' + index + '/[0-9A-Z]{26}$'))
    const pageId = path.split('/').at(-1), api = f.root + '/interfaces/' + pageId
    const first = await f.call(f.people.creator.cookie, api)
    assert.equal(first.version, 1)
    const openSection = first.tabs[0].sections[0].id, plainSection = first.tabs[0].sections[1].id
    const sectionPath = (version, sectionId = openSection) => api + '/versions/' + version + '/sections/' + sectionId

    const exportPath = '/api/v1/records/base-export'
    const baseJson = { appId: f.appId, format: 'json' }
    const incomplete = await f.request(h.cookie, exportPath, baseJson)
    assert.equal(incomplete.status, 400)
    assert.match((await incomplete.json()).error.message, /installation archive to preserve them/i)
    const schemaOnly = await f.call(h.cookie, exportPath, { ...baseJson, includeRecords: false })
    assert.ok(schemaOnly.omissions.includes('Published interface pages and their version histories are excluded.'))
    assert.doesNotMatch(schemaOnly.content, /Purchasing desk|Selected Member/)
    const otherApp = createUlid()
    await f.createBase(otherApp, 'Purchasing', createUlid(), [{ ...f.title, id: createUlid() }])
    const otherRoot = '/api/v1/apps/' + otherApp
    const otherPage = otherRoot + '/interfaces/' + pageId
    for (const suffix of ['', '/versions/1/sections/' + openSection]) {
      assert.equal((await f.request(h.cookie, otherPage + suffix)).status, 404)
    }
    const otherAudience = (await f.call(h.cookie, otherRoot + '/interfaces/options')).members.map(person => person.id)
    assert.equal((await f.request(h.cookie, otherPage, { kind: 'publish', expectedVersion: 0,
      commandId: createUlid(), layout: first.editor.layout, audience: otherAudience })).status, 404)
    assert.deepEqual((await f.call(h.cookie, otherRoot + '/interfaces')).items, [])
    const owner = await signIn(browser, h.origin, h.cookie, 1440)
    await owner.goto(h.origin + '/app')
    const sameName = (await homeBases(owner, h.origin)).filter(base => base.name === 'Purchasing')
    assert.deepEqual(sameName.map(base => base.id).sort(), [f.appId, otherApp].sort())
    await owner.context().close()

    await member.goto(h.origin + index)
    await member.getByRole('link', { name: 'Purchasing desk' }).click()
    await expect(member.getByRole('heading', { name: 'Purchasing desk' })).toBeVisible()
    await expect(member.getByRole('button', { name: 'Edit page' })).toHaveCount(0)
    const grid = member.getByRole('region', { name: 'Open orders grid', exact: true })
    await expect(grid.getByRole('cell', { name: 'Maple Supplies' })).toBeVisible()
    await expect(grid.getByRole('row')).toHaveCount(2)
    await expect(grid.getByRole('columnheader', { name: 'Private margin' })).toHaveCount(0)
    await grid.getByRole('button', { name: 'View details for row 1' }).click()
    const details = member.getByRole('region', { name: 'Record details', exact: true })
    await expect(details.getByText('Use the side entrance')).toBeVisible()
    await expect(details.getByText('Private margin')).toHaveCount(0)
    assert.equal(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    await member.getByRole('tab', { name: 'Receiving' }).press('ArrowRight')
    await expect(member.getByRole('tabpanel', { name: 'Archive' }).getByText('Closed order')).toBeVisible()
    await expect(member.getByText('Policy hidden order')).toHaveCount(0)

    const allowed = await f.call(f.people.member.cookie, sectionPath(1))
    assert.deepEqual(allowed.rows.map(record => record.id), [f.visible])
    assert.deepEqual(Object.keys(allowed.rows[0].fields), [f.title.id])
    const detail = await f.call(f.people.member.cookie, sectionPath(1) + '?recordId=' + f.visible)
    assert.deepEqual(Object.keys(detail.row.fields), [f.title.id, f.queue.id, f.note.id])
    assert.doesNotMatch(JSON.stringify(detail), /Private margin|Reserved internal amount/)
    for (const id of [f.hidden, f.filtered]) assert.equal((await f.request(f.people.member.cookie, sectionPath(1) + '?recordId=' + id)).status, 404)
    assert.equal((await f.request(f.people.member.cookie, sectionPath(1, plainSection) + '?recordId=' + f.visible)).status, 404)
    assert.equal((await f.request(f.people.member.cookie, api + '/history')).status, 403)
    assert.equal((await f.request(f.people.member.cookie, api + '/versions/1')).status, 403)
    const audience = (await f.call(h.cookie, f.root + '/interfaces/options')).members
    assert.ok(audience.some(person => person.id === f.people.member.id))
    assert.ok(!audience.some(person => person.id === f.people.outsider.id))
    assert.equal((await f.request(f.people.member.cookie, api, { kind: 'publish', commandId: createUlid(),
      expectedVersion: 1, layout: first.editor.layout, audience: first.editor.audience })).status, 403)
    for (const suffix of ['', '?recordId=' + f.visible]) {
      assert.equal((await f.request(f.people.unselected.cookie, sectionPath(1) + suffix)).status, 404)
      assert.equal((await f.request(f.people.outsider.cookie, sectionPath(1) + suffix)).status, 403)
    }
    assert.deepEqual((await f.call(f.people.unselected.cookie, f.root + '/interfaces')).items, [])
    assert.equal((await f.request(f.people.unselected.cookie, api)).status, 404)
    assert.equal((await f.request(f.people.outsider.cookie, api)).status, 403)
    const refused = await outsider.goto(h.origin + path)
    assert.equal(refused.status(), 404)
    assert.doesNotMatch(await refused.text(), /Purchasing desk|Maple Supplies|Private margin/)

    await creator.getByRole('button', { name: 'Edit page' }).click()
    await creator.getByLabel('Page title').fill('Receiving desk')
    await firstTab.getByLabel('Tab name').fill('Today')
    await creator.getByRole('checkbox', { name: /^Unselected Member/ }).check()
    await creator.getByRole('button', { name: 'Publish version' }).click()
    await expect(creator.getByRole('heading', { name: 'Receiving desk' })).toBeVisible()
    assert.equal((await f.call(f.people.unselected.cookie, api)).version, 2)
    await member.reload()
    await expect(member.getByRole('heading', { name: 'Receiving desk' })).toBeVisible()
    await expect(member.getByRole('tab', { name: 'Today' })).toBeVisible()
    assert.equal((await f.request(f.people.member.cookie, sectionPath(1))).status, 404)
    await creator.getByRole('button', { name: 'Version history' }).click()
    await expect(creator.getByText(/Purchasing desk · Interface Creator/)).toBeVisible()
    await creator.getByRole('button', { name: 'Open version 1' }).click()
    await expect(creator.getByText('Version 1 · Read-only')).toBeVisible()
    await expect(creator.getByRole('tab', { name: 'Receiving' })).toBeVisible()
    await expect(creator.getByLabel('Page title')).toHaveCount(0)
    await expect(creator.getByRole('button', { name: 'Edit page' })).toBeDisabled()
    const restored = creator.waitForRequest(req => req.method() === 'POST' && req.url().endsWith(api))
    await creator.getByRole('button', { name: 'Restore as new version' }).click()
    const restoreInput = (await restored).postDataJSON()
    await expect(creator.getByRole('heading', { name: 'Purchasing desk' })).toBeVisible()
    await expect(creator.getByText('Version 3', { exact: true })).toBeVisible()
    const replayed = await f.call(f.people.creator.cookie, api, restoreInput)
    assert.equal(replayed.value.version, 3)
    assert.equal((await f.request(f.people.creator.cookie, api, { ...restoreInput, commandId: createUlid() })).status, 409)
    const current = await f.call(f.people.creator.cookie, api)
    assert.deepEqual(current.editor.layout, first.editor.layout)
    assert.deepEqual(current.editor.audience, first.editor.audience)
    assert.equal((await f.request(f.people.unselected.cookie, api)).status, 404)
    assert.deepEqual((await f.call(f.people.creator.cookie, api + '/history')).items.map(item => item.version), [3, 2, 1])
    await member.reload()
    await expect(member.getByRole('heading', { name: 'Purchasing desk' })).toBeVisible()
    await expect(member.getByRole('tab', { name: 'Receiving' })).toBeVisible()
    await expect(member.getByText('Version 3', { exact: true })).toBeVisible()

    const saved = await f.call(h.cookie, '/api/v1/views/' + f.openGrid)
    await f.call(h.cookie, '/api/v1/commands/view.delete', {
      commandId: createUlid(), input: { viewId: f.openGrid },
      expected: [{ ref: { appId: f.appId, entityId: '00000000000000000000000002', recordId: f.openGrid }, version: saved.version }],
    })
    const restore = () => f.request(f.people.creator.cookie, api, { kind: 'restore', version: 1, expectedVersion: 3, commandId: createUlid() })
    const missingGrid = await restore()
    assert.equal(missingGrid.status, 404)
    assert.match((await missingGrid.json()).error.message, /shared saved grid/i)

    await h.db.prepare("UPDATE authority_memberships SET state='revoked',version=version+1 WHERE app_id=? AND principal_id=?")
      .bind(f.appId, f.people.member.id).run()
    assert.equal((await f.request(f.people.member.cookie, sectionPath(3))).status, 403)
    assert.equal((await f.request(f.people.member.cookie, api)).status, 403)
    const staleAudience = await restore()
    assert.equal(staleAudience.status, 400)
    assert.match((await staleAudience.json()).error.message, /current base members/i)
    assert.deepEqual((await f.call(f.people.creator.cookie, api + '/history')).items.map(item => item.version), [3, 2, 1])
  } finally {
    await browser?.close()
    await h.close()
  }
})

contract('IFACE-007', 'Two signed-in viewers see their assigned rows before pagination and cannot open each other’s details', async () => {
  const h = await recordsBrowserRuntime()
  let browser
  try {
    const f = await interfaceFixture(h, { withAssignments: true })
    const { creator, member, unselected: secondMember } = f.people
    const firstIds = [f.visible], secondIds = []
    const unassigned = await f.record('Unassigned order', 'Open')
    // Place another viewer’s rows ahead of most of the first viewer’s rows.
    for (let index = 1; index <= 26; index++) secondIds.push(await f.record('Second viewer order ' + index, 'Open', secondMember.id))
    for (let index = 1; index <= 25; index++) firstIds.push(await f.record('First viewer order ' + index, 'Open', member.id))

    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    const designer = await signIn(browser, h.origin, creator.cookie, 1440)
    const first = await signIn(browser, h.origin, member.cookie, 390)
    const second = await signIn(browser, h.origin, secondMember.cookie, 390)
    await designer.goto(h.origin + '/app/records/' + f.appId + '/interfaces')
    await designer.getByRole('button', { name: 'New interface page' }).click()
    await designer.getByLabel('Page title').fill('Receiving assignments')
    await designer.getByRole('checkbox', { name: /^Selected Member/ }).check()
    await designer.getByRole('checkbox', { name: /^Unselected Member/ }).check()
    await designer.getByLabel('Tab name').fill('Receiving')
    await designer.getByLabel('Section title').fill('Assigned open orders')
    await designer.getByLabel('Saved grid').selectOption(f.openGrid)
    await designer.getByLabel('Records to show').selectOption({ label: 'Viewer’s records by Assignee' })
    await designer.getByRole('button', { name: 'Publish version' }).click()
    await expect(designer.getByRole('heading', { name: 'Receiving assignments', exact: true })).toBeVisible()

    const path = new URL(designer.url()).pathname
    const api = f.root + '/interfaces/' + path.split('/').at(-1)
    const published = await f.call(creator.cookie, api)
    const part = published.editor.layout.tabs[0].sections[0]
    assert.equal(part.viewerFieldId, f.assignee.id)
    const section = api + '/versions/1/sections/' + part.id

    const invalidLayout = structuredClone(published.editor.layout)
    invalidLayout.tabs[0].sections[0].viewerFieldId = f.title.id
    const invalid = await f.request(creator.cookie, api, { kind: 'publish', commandId: createUlid(),
      expectedVersion: 1, layout: invalidLayout, audience: published.editor.audience })
    assert.equal(invalid.status, 400)
    assert.match((await invalid.json()).error.message, /choose a person field/i)

    const cases = [
      { page: first, viewer: member, ownIds: firstIds, otherIds: secondIds, own: 'Maple Supplies', other: /^Second viewer order/ },
      { page: second, viewer: secondMember, ownIds: secondIds, otherIds: firstIds, own: 'Second viewer order 1', other: /^First viewer order|Maple Supplies/ },
    ]
    for (const { page, viewer, ownIds, otherIds, own, other } of cases) {
      await page.goto(h.origin + path)
      const grid = page.getByRole('region', { name: 'Assigned open orders grid', exact: true })
      await expect(grid.getByRole('cell', { name: own, exact: true })).toBeVisible()
      await expect(grid.getByRole('row')).toHaveCount(26)
      await expect(grid.getByRole('cell', { name: other })).toHaveCount(0)
      await expect(grid.getByRole('columnheader', { name: 'Assignee' })).toHaveCount(0)
      await grid.getByRole('row').filter({ has: page.getByRole('cell', { name: own, exact: true }) })
        .getByRole('button', { name: /View details for row/ }).click()
      await expect(page.getByRole('region', { name: 'Record details', exact: true }).getByText(own, { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Next rows' }).click()
      await expect(grid.getByRole('row')).toHaveCount(2)

      const layout = await f.call(viewer.cookie, api)
      assert.ok(!('viewerFieldId' in layout.tabs[0].sections[0]))
      const front = await f.call(viewer.cookie, section)
      assert.equal(front.rows.length, 25)
      assert.ok(front.nextCursor)
      const next = new URLSearchParams({ cursor: front.nextCursor })
      const tail = await f.call(viewer.cookie, section + '?' + next)
      assert.equal(tail.nextCursor, null)
      assert.deepEqual([...front.rows, ...tail.rows].map(row => row.id).sort(), [...ownIds].sort())
      const recordId = tail.rows[0].id
      const detail = await f.call(viewer.cookie, section + '?' + new URLSearchParams({ recordId }))
      assert.equal(detail.row.id, recordId)
      assert.deepEqual(detail.row.fields[f.assignee.id], { state: 'value', value: viewer.id })
      for (const id of [otherIds[0], unassigned, f.hidden, f.filtered]) {
        const denied = await f.request(viewer.cookie, section + '?recordId=' + id)
        assert.equal(denied.status, 404)
        assert.equal((await denied.json()).error.code, 'not_found')
      }
      next.set('recordId', otherIds[0])
      assert.equal((await f.request(viewer.cookie, section + '?' + next)).status, 404)
    }
    const firstPage = await f.call(member.cookie, section)
    assert.equal((await f.request(secondMember.cookie, section + '?' + new URLSearchParams({ cursor: firstPage.nextCursor }))).status, 409)

    const policy = await h.db.prepare(`SELECT p.id, p.rules_json FROM authority_memberships m
      JOIN authority_policies p ON p.id = m.policy_id WHERE m.app_id = ? AND m.principal_id = ?`)
      .bind(f.appId, member.id).first()
    const rules = JSON.parse(policy.rules_json)
    const orders = rules.find(rule => rule.entityId === f.entityId)
    orders.readableFields = orders.readableFields.filter(id => id !== f.assignee.id)
    await h.db.prepare('UPDATE authority_policies SET rules_json = ?, version = version + 1 WHERE id = ?')
      .bind(JSON.stringify(rules), policy.id).run()
    for (const query of ['', '?recordId=' + f.visible]) {
      const denied = await f.request(member.cookie, section + query)
      assert.equal(denied.status, 404)
      assert.match((await denied.json()).error.message, /assignment field is unavailable/i)
    }
  } finally {
    await browser?.close()
    await h.close()
  }
})
