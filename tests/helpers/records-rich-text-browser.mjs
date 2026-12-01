import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../../src/core/shared/ids.ts'
import { formattedNote } from '../fixtures/rich-text.mjs'
import { baseAction } from './records-base-menu.mjs'
import { recordsBrowserRuntime } from './records-browser-runtime.mjs'
import { recordsBrowserWidths } from './records-browser-widths.mjs'
import { recordsJourney } from './records-browser-journey.mjs'

const plainNote = '# Plain heading\n\n**Literal**'
const embeddedHtml = [
  '',
  '<div id="raw-note-html">Raw markup</div>',
  '',
  '<script>window.rawNoteRan = true</script>',
  '',
  '<img src="/raw-note-image" onerror="window.rawNoteRan = true">',
  '',
  '![Remote image](/raw-note-image)',
  '',
  '[Unsafe link](javascript:alert%281%29)',
  '',
].join('\n')

async function assertFormatted(note) {
  for (const [level, name] of [[1, 'Launch notes'], [2, 'Preparation'], [3, 'Details']]) {
    await expect(note.getByRole('heading', { level, name })).toBeVisible()
  }
  for (const [selector, content] of [
    ['strong', 'Bold'], ['em', 'italic'], ['del', 'old'], ['p code', 'inline code'],
    ['ul li', 'Bullet item'], ['ol li', 'Numbered item'], ['blockquote', 'Quoted text'],
    ['pre code', 'const title = "Café, 北";'],
  ]) {
    await expect(note.locator(selector).filter({ hasText: content })).toBeVisible()
  }
  const tasks = note.getByRole('checkbox')
  await expect(tasks).toHaveCount(2)
  await expect(tasks.first()).toBeChecked()
  await expect(tasks.first()).toBeDisabled()
  await expect(tasks.last()).not.toBeChecked()
  await expect(note.getByRole('link', { name: 'Checklist guide' })).toHaveAttribute('href', 'https://example.com/guide')
}

export async function recordsRichTextBrowser(output) {
  const h = await recordsBrowserRuntime()
  let browser
  try {
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      args: ['--use-mock-keychain', '--password-store=basic'],
    })
    for (const width of recordsBrowserWidths()) {
      const context = await browser.newContext({ viewport: { width, height: 900 } })
      try {
        const separator = h.cookie.indexOf('=')
        await context.addCookies([{ name: h.cookie.slice(0, separator), value: h.cookie.slice(separator + 1), url: h.origin }])
        const page = await context.newPage()
        const j = recordsJourney(page, h.origin, output, width)
        const imageRequests = []
        page.on('request', request => { if (request.url().endsWith('/raw-note-image')) imageRequests.push(request.url()) })
        await page.goto(h.origin + '/app/records')
        await baseAction(page, 'New base', j.action)
        const baseName = `Notes ${width}`
        await page.getByLabel('Base name').fill(baseName)
        await page.getByLabel('Table name').fill('Projects')
        await page.getByLabel('Field name').fill('Project')
        await j.field('Plain notes', 'long_text', async field => {
          await expect(field.getByLabel('Text format')).toHaveValue('plain')
        })
        await j.field('Rich notes', 'long_text', async field => {
          await field.getByLabel('Text format').selectOption('markdown')
        })
        await page.getByRole('button', { name: 'Preview schema changes' }).click()
        await page.getByLabel('I reviewed the data changes and owner access.').check()
        const { appId } = await j.command(page.getByRole('button', { name: 'Adopt schema' }), 'release.adopt')
        await page.getByRole('link', { name: `Open ${baseName}` }).click()

        await page.getByRole('button', { name: 'New record', exact: true }).click()
        await page.getByLabel('Project', { exact: true }).fill('Launch project')
        await page.getByLabel('Plain notes', { exact: true }).fill(plainNote)
        const input = page.getByLabel('Rich notes', { exact: true })
        await input.fill('Launch notes')
        await page.getByLabel('Markdown format').selectOption({ label: 'Heading 1' })
        await page.getByRole('button', { name: 'Apply format' }).click()
        await expect(input).toHaveValue('# Launch notes')
        const source = formattedNote + embeddedHtml
        await input.fill(source)
        await page.getByText('Preview formatting', { exact: true }).click()
        await assertFormatted(page.locator('.cr-rich-text-editor .cr-rich-text'))
        const row = await j.command(page.getByRole('button', { name: 'Save record', exact: true }), 'record.create')

        const { entityId } = row.ref
        const read = async (url, options) => {
          const response = await context.request.fetch(h.origin + url, options)
          assert.equal(response.status(), 200, await response.text())
          return (await response.json()).data
        }
        const schema = await read(`/api/v1/apps/${appId}/entities/${entityId}`)
        const rich = schema.fields.find(field => field.label === 'Rich notes')
        const plain = schema.fields.find(field => field.label === 'Plain notes')
        assert.equal(rich.textFormat, 'markdown')
        assert.equal(plain.textFormat, 'plain')
        const restSchema = `/api/v1/apps/${appId}/rest/entities/${entityId}`
        const restFields = (await read(restSchema)).fields
        assert.equal(restFields.find(field => field.id === rich.id).textFormat, 'markdown')
        assert.equal(restFields.find(field => field.id === plain.id).textFormat, 'plain')
        assert.equal(restFields.find(field => field.label === 'Project').textFormat, undefined)
        const rest = `${restSchema}/records/${row.id}`
        const saved = await read(rest)
        assert.equal(saved.fields[rich.id].value, source)
        assert.equal(saved.fields[plain.id].value, plainNote)

        const cell = page.locator(`[data-field-id="${rich.id}"]`)
        await expect(cell.locator('.cr-rich-text')).toBeVisible()
        await cell.dblclick()
        const gridInput = cell.getByRole('textbox', { name: 'Edit Rich notes' })
        await expect(gridInput).toHaveValue(source)
        const gridSource = source + '\nEdited in the grid.\n'
        await gridInput.fill(gridSource)
        await j.command(cell.getByRole('button', { name: 'Save cell' }), 'record.patch')
        await expect(cell.locator('.cr-rich-text').getByText('Edited in the grid.')).toBeVisible()
        const gridSaved = await read(rest)
        assert.equal(gridSaved.fields[rich.id].value, gridSource)

        await page.getByRole('link', { name: 'Launch project', exact: true }).click()
        await page.reload()
        const detail = page.locator('.cr-record-fields')
        await expect(detail.locator('.cr-long-text')).toHaveText(plainNote)
        assert.equal(await detail.locator('.cr-long-text').textContent(), plainNote)
        await assertFormatted(detail.locator('.cr-rich-text'))
        await expect(detail.locator('#raw-note-html, script, img, [onerror]')).toHaveCount(0)
        await expect(detail.getByText('Unsafe link', { exact: true })).toBeVisible()
        await expect(detail.getByRole('link', { name: 'Unsafe link' })).toHaveCount(0)
        assert.deepEqual(imageRequests, [])
        assert.equal(await page.evaluate(() => window.rawNoteRan), undefined)

        const { csrfToken } = await (await context.request.get(h.origin + '/auth/csrf')).json()
        const restSource = (gridSource + '\nUpdated through REST.  \n').replaceAll('\n', '\r\n')
        await read(rest, {
          method: 'PATCH', headers: { origin: h.origin, 'x-csrf-token': csrfToken },
          data: { commandId: createUlid(), version: gridSaved.version, changes: { [rich.id]: restSource } },
        })
        assert.equal((await read(rest)).fields[rich.id].value, restSource)
        await page.reload()
        await expect(detail.getByText('Updated through REST.')).toBeVisible()
        await page.getByRole('button', { name: 'Edit record', exact: true }).click()
        await expect(input).toHaveValue(restSource.replaceAll('\r\n', '\n'))
        await page.getByLabel('Project', { exact: true }).fill('Updated project')
        await j.command(page.getByRole('button', { name: 'Save record', exact: true }), 'record.patch')
        const afterEdit = await read(rest)
        assert.equal(afterEdit.fields[rich.id].value, restSource)

        await read(rest, {
          method: 'PATCH', headers: { origin: h.origin, 'x-csrf-token': csrfToken },
          data: { commandId: createUlid(), version: afterEdit.version, changes: { [rich.id]: null } },
        })
        const blank = await read(rest)
        await page.getByRole('link', { name: 'Back to records' }).click()
        await expect(cell.getByText('Not set')).toBeVisible()
        await cell.dblclick()
        await expect(gridInput).toHaveValue('')
        await cell.getByRole('button', { name: 'Save cell' }).click()
        await expect(gridInput).toHaveCount(0)
        await expect(cell.getByText('Not set')).toBeVisible()
        const afterBlankSave = await read(rest)
        assert.equal(afterBlankSave.fields[rich.id].value, null)
        assert.equal(afterBlankSave.version, blank.version)
        assert.deepEqual(j.errors, [])
      } finally {
        await context.close()
      }
    }
  } finally {
    await browser?.close()
    await h.close()
  }
}
