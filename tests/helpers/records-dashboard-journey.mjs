import assert from 'node:assert/strict'
import { chromium, expect as playwrightExpect } from '@playwright/test'
import { createUlid } from '../../src/core/shared/ids.ts'
import { encodeValues } from '../../src/domains/records/codec.server.ts'
import { compileSchema } from '../../src/domains/records/descriptors.server.ts'
import { ownerRules } from '../../src/domains/records/manual/authority.server.ts'
import { recordsBrowserRuntime } from './records-browser-runtime.mjs'
import { recordsBrowserWidths } from './records-browser-widths.mjs'

const owner = '00000000000000000000000981'
const expect = playwrightExpect.configure({ timeout: 30000 })

async function fixture(db) {
  const appId = createUlid(), entityId = createUlid(), policyId = createUlid()
  const now = new Date().toISOString()
  const field = (label, type, choices) => ({
    id: createUlid(), label, type, required: label === 'Deal', unique: false,
    ...(choices ? { options: choices.map(label => ({ id: createUlid(), label })) } : {}),
  })
  const title = field('Deal', 'text'), region = field('Region', 'select', ['North', 'South'])
  const stage = field('Stage', 'select', ['Open', 'Closed'])
  const amount = field('Amount', 'number'), rank = field('Rank', 'number'), budget = field('Budget', 'money')
  const note = field('Internal note', 'text')
  const { descriptor, sql } = compileSchema({
    appId, id: entityId, label: 'Deals', version: 1, createdAt: now, updatedAt: now,
    physicalRevision: 'dashboard-browser-proof', primaryFieldId: title.id,
    fields: [title, region, stage, amount, rank, budget, note],
    lifecycle: { states: ['active'], initial: 'active', transitions: [] },
  }, () => undefined)
  for (const statement of sql) await db.prepare(statement).run()
  await db.prepare('INSERT INTO record_schemas VALUES(?,?,?,?,?,?,?)').bind(entityId, appId, 1, descriptor.schema.physicalRevision, JSON.stringify(descriptor.schema), now, now).run()

  const north = region.options[0].id, south = region.options[1].id
  const open = stage.options[0].id, closed = stage.options[1].id
  const hidden = createUlid(), alpha = createUlid()
  const names = ['Alpha', 'Bravo', 'Closed lead', 'Delta', 'Restricted lead']
  const rows = [
    [alpha, names[0], north, open, '0.1', '1', '101'],
    [createUlid(), names[1], north, open, '0.2', '2', '2020', 'AUD', 3],
    [createUlid(), names[2], north, closed, '7.25', '3', '725', 'USD'],
    // This contribution sorts after the 200 filler rows in an unfiltered query.
    [createUlid(Date.parse(now) + 60_000), names[3], south, open, '2.4', '2', '240'],
    [hidden, names[4], north, open, '9999', '1', '999900'],
    ...Array.from({ length: 200 }, (_, index) => [createUlid(), `Unpriced lead ${index + 1}`, south, closed, null, null, null]),
  ]
  const inserts = rows.map(([id, name, r, s, value, x, minor, currency = 'AUD', scale = 2]) => {
    const values = encodeValues(descriptor, {
      [title.id]: name, [region.id]: r, [stage.id]: s, [amount.id]: value, [rank.id]: x,
      [budget.id]: minor === null ? null : { minor, currency, scale }, [note.id]: 'Internal only',
    }, true)
    const columns = Object.keys(values).map(key => `"${key}"`).join(',')
    const placeholders = Object.keys(values).map(() => '?').join(',')
    return db.prepare(`INSERT INTO "${descriptor.table.tableId}" (id,version,created_at,updated_at,lifecycle,schema_version,${columns}) VALUES (?,1,?,?,'active',1,${placeholders})`).bind(id, now, now, ...Object.values(values))
  })
  await db.batch(inserts)

  const rules = ownerRules(owner, [descriptor.schema])
  rules[0].rows = { kind: 'condition', fieldId: title.id, op: 'ne', value: names[4] }
  rules[0].readableFields = rules[0].readableFields.filter(id => id !== note.id)
  await db.prepare('INSERT INTO authority_policies(id,app_id,name,rules_json,version,created_at,updated_at) VALUES(?,?,?,?,1,?,?)').bind(policyId, appId, 'Dashboard browser proof', JSON.stringify(rules), Date.now(), Date.now()).run()
  await db.prepare("INSERT INTO authority_memberships(principal_id,app_id,policy_id,legacy,state,version) VALUES(?,?,?,0,'active',1)").bind(owner, appId, policyId).run()
  return { appId, entityId, alpha, hidden }
}

export async function recordsDashboardJourney() {
  let runtime, browser
  try {
    runtime = await recordsBrowserRuntime()
    const { appId, entityId, alpha, hidden } = await fixture(runtime.db)
    const base = `/app/records/${appId}/${entityId}`
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
    for (const width of recordsBrowserWidths()) {
      const context = await browser.newContext({ viewport: { width, height: 900 } })
      const page = await context.newPage()
      try {
        const boundary = runtime.cookie.indexOf('=')
        await context.addCookies([{ name: runtime.cookie.slice(0, boundary), value: runtime.cookie.slice(boundary + 1), url: runtime.origin }])
        const forbidden = await page.request.get(`${runtime.origin}/api/v1/apps/${appId}/entities/${entityId}/records/${hidden}`)
        assert.equal(forbidden.status(), 404)
        await page.goto(runtime.origin + base)
        if (width <= 600) await page.getByRole('button', { name: 'Deals ▾', exact: true }).click()
        await page.getByRole('link', { name: 'Dashboard', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Deals dashboard' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Record count, 204. View records' })).toBeVisible()
        await expect(page.getByRole('heading', { name: 'Bar chart' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'All records, 204. View records' })).toBeVisible()
        if (width <= 600) await page.getByRole('button', { name: 'Dashboard ▾', exact: true }).click()
        await expect(page.getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page')
        if (width <= 600) await page.keyboard.press('Escape')
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
        await page.getByRole('button', { name: 'Record count, 204. View records' }).click()
        const countDrill = page.getByRole('dialog', { name: 'Records for Record count' })
        await expect(countDrill.getByText('204 records behind this result')).toBeVisible()
        await expect(countDrill.getByRole('link')).toHaveCount(30)
        await countDrill.getByRole('button', { name: 'Next records' }).click()
        await expect(countDrill.getByText('31–60 of 204')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(countDrill).toBeHidden()

        const apply = () => page.getByRole('button', { name: 'Apply dashboard' }).click()
        await page.getByLabel('Measure').selectOption({ label: 'Sum Amount' })
        await page.getByLabel('Chart grouping').selectOption({ label: 'Region' })
        await page.getByLabel('Pivot rows').selectOption({ label: 'Region' })
        await page.getByLabel('Pivot columns').selectOption({ label: 'Stage' })
        await page.getByText('Filters', { exact: true }).click()
        await page.getByRole('button', { name: 'Add condition', exact: true }).click()
        await expect(page.getByRole('option', { name: 'Internal note', exact: true })).toHaveCount(0)
        await page.getByLabel('Field', { exact: true }).selectOption({ label: 'Stage' })
        await page.getByLabel('Stage', { exact: true }).selectOption({ label: 'Open' })
        await apply()

        const drill = async (name, titles, openFirst = false) => {
          await page.getByRole('button', { name, exact: true }).click()
          const dialog = page.getByRole('dialog', { name: /^Records for / })
          await expect(dialog.getByText(`${titles.length} ${titles.length === 1 ? 'record' : 'records'} behind this result`)).toBeVisible()
          await expect(dialog.getByRole('link')).toHaveCount(titles.length)
          for (const title of titles) await expect(dialog.getByRole('link', { name: title, exact: true })).toBeVisible()
          await expect(dialog.getByRole('link', { name: 'Restricted lead' })).toHaveCount(0)
          if (openFirst) await dialog.getByRole('link', { name: titles[0], exact: true }).click()
          else {
            await page.keyboard.press('Escape')
            await expect(dialog).toBeHidden()
          }
        }

        await expect(page.getByText('3 matching records', { exact: true })).toBeVisible()
        await drill('Total Amount, 2.7. View records', ['Alpha', 'Bravo', 'Delta'])
        await drill('North / Open, 0.3. View records', ['Alpha', 'Bravo'])

        for (const type of ['Bar', 'Line', 'Area', 'Pie', 'Scatter']) {
          await page.getByLabel('Chart type').selectOption(type)
          if (type === 'Scatter') await page.getByLabel('Chart grouping').selectOption({ label: 'Rank' })
          await apply()
          const chart = page.getByRole('region', { name: `${type} chart` })
          const canvas = chart.locator('canvas')
          await expect(canvas).toBeVisible()
          await expect.poll(() => canvas.evaluate(node => node.getContext('2d').getImageData(0, 0, node.width, node.height).data.some((channel, index) => index % 4 === 3 && channel > 0))).toBe(true)
          if (type === 'Scatter') {
            await expect(chart.getByRole('button', { name: '1, 0.1. View records', exact: true })).toBeVisible()
            await drill('2, 2.6. View records', ['Bravo', 'Delta'])
          } else {
            await expect(chart.getByRole('button', { name: 'South, 2.4. View records', exact: true })).toBeVisible()
            await drill('North, 0.3. View records', ['Alpha', 'Bravo'])
          }
        }

        await page.getByLabel('Measure').selectOption({ label: 'Sum Budget' })
        await page.getByLabel('Chart type').selectOption('Pie')
        await page.getByLabel('Chart grouping').selectOption({ label: 'Region' })
        await page.getByRole('button', { name: 'Remove condition 1' }).click()
        await apply()
        const pie = page.getByRole('region', { name: 'Pie chart' })
        await expect(pie.getByText('Mixed currencies cannot be aggregated.')).toBeVisible()
        await expect(pie.getByText('At least one group total is unavailable.', { exact: false })).toBeVisible()
        await expect(pie.locator('canvas')).toHaveCount(0)
        await expect(pie.getByRole('button', { name: 'South, AUD 2.4. View records', exact: true })).toBeVisible()

        await page.getByLabel('Chart type').selectOption('Scatter')
        await page.getByLabel('Chart grouping').selectOption({ label: 'Rank' })
        await page.getByRole('button', { name: 'Add condition', exact: true }).click()
        await page.getByLabel('Field', { exact: true }).selectOption({ label: 'Stage' })
        await page.getByLabel('Stage', { exact: true }).selectOption({ label: 'Open' })
        await apply()
        await expect(page.getByRole('button', { name: 'Total Budget, AUD 5.43. View records', exact: true })).toBeVisible()
        await page.reload()
        await expect(page.getByLabel('Chart type')).toHaveValue('Scatter')
        await expect(page.getByRole('button', { name: 'Total Budget, AUD 5.43. View records', exact: true })).toBeVisible()
        await drill('North / Open, AUD 3.03. View records', ['Alpha', 'Bravo'], true)
        await expect(page).toHaveURL(`${runtime.origin}${base}/${alpha}`)
        await expect(page.getByRole('heading', { name: 'Alpha', level: 1, exact: true })).toBeVisible()
      } catch (error) {
        const dashboard = await page.getByRole('region', { name: 'Deals dashboard' }).allTextContents()
        throw new Error(`Dashboard at ${width}px: ${dashboard.join(' ').slice(0, 1600)}`, { cause: error })
      } finally {
        await context.close()
      }
    }
  } finally {
    await browser?.close()
    await runtime?.close()
  }
}
