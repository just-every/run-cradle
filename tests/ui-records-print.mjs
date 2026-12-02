import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { extractImages, extractText, getDocumentProxy } from 'unpdf'
import { contract } from './contract.mjs'
import { recordsBrowserRuntime } from './helpers/records-browser-runtime.mjs'
import { recordsPrintFixture } from './helpers/records-print-fixture.mjs'
import { displayAction } from './helpers/records-table-tools.mjs'
import { waitForAppDocument } from './helpers/app-document-ready.mjs'
import { waitForSavedViewPages } from './helpers/records-view-pages.mjs'

async function openPreview(page, action) {
  const [preview] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('link', { name: action, exact: true }).click(),
  ])
  return preview
}

async function readPdf(page, [width, height], verify) {
  const bytes = await page.pdf({ preferCSSPageSize: true })
  const pdf = await getDocumentProxy(new Uint8Array(bytes))
  try {
    const first = await pdf.getPage(1)
    const viewport = first.getViewport({ scale: 1 })
    assert.ok(Math.abs(viewport.width - width) < 2 && Math.abs(viewport.height - height) < 2,
      `Expected ${width} × ${height} points, got ${viewport.width} × ${viewport.height}`)
    const { text } = await extractText(pdf, { mergePages: true })
    const normalized = text.replace(/\s+/g, ' ')
    assert.doesNotMatch(normalized, /Internal margin|982345\.67|Restricted order marker|777777|Save as PDF|Paper size|Edit record/)
    await verify(pdf, normalized)
  } finally {
    await pdf.loadingTask.destroy()
  }
}

contract('REPORT-002', 'A restricted viewer prints a record and all matching saved-view pages with readable totals', async () => {
  const h = await recordsBrowserRuntime()
  let browser
  try {
    const { cookie, appId, entityId, recordId, restrictedRecordId, view, privateView } = await recordsPrintFixture(h)
    browser = await chromium.launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const [cookieName, ...cookieValue] = cookie.split('=')
    await context.addCookies([{ name: cookieName, value: cookieValue.join('='), url: h.origin }])
    await context.addInitScript(() => { window.print = () => { document.documentElement.dataset.printOpened = 'true' } })
    const page = await context.newPage()
    const base = `${h.origin}/app/records/${appId}/${entityId}`
    await page.goto(`${base}/${recordId}`)
    await expect(page.getByRole('heading', { name: 'Visible PO-001' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit record', exact: true })).toBeDisabled()
    const record = await openPreview(page, 'Print')
    await record.getByRole('button', { name: 'Print', exact: true }).click()
    await expect(record.locator('html')).toHaveAttribute('data-print-opened', 'true')
    await readPdf(record, [612, 792], async (pdf, text) => {
      for (const expected of ['Visible PO-001', 'Order value 125.25', 'Approved Yes', 'Stage Ready',
        'Warehouse notes Omitted column marker', 'Inspection image Inspection-photo.png', 'Linked customer Northstar Supply']) {
        assert.ok(text.includes(expected), `Record PDF is missing ${expected}: ${text}`)
      }
      assert.ok((await extractImages(pdf, 1)).length > 0, 'Visible attachment thumbnail is painted in the PDF')
    })
    await record.close()

    await page.goto(base)
    await waitForAppDocument(page)
    const viewRead = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.origin === h.origin && url.pathname === `/api/v1/views/${view.id}/query` && response.request().method() === 'POST'
    })
    const [viewResponse] = await Promise.all([viewRead, displayAction(page, view.name)])
    assert.equal(viewResponse.status(), 200, 'The viewer can read the saved view')
    await page.getByRole('heading', { name: view.name, exact: true }).waitFor()
    let saved
    const pdfQuery = (path, body) => path === `/api/v1/views/${view.id}/query` && body.limit === 200 && body.includeGroups === false && body.fields === undefined
    const renderedRows = await waitForSavedViewPages(context, async () => { saved = await openPreview(page, 'Save as PDF') }, pdfQuery)
    assert.equal(renderedRows, 201, 'The preview reads every matching record before printing')
    await saved.getByText(/Choose “Save as PDF”/).waitFor()
    await saved.getByLabel('Paper size').selectOption('a4')
    await saved.getByLabel('Orientation').selectOption('landscape')
    await saved.getByRole('button', { name: 'Open print dialog' }).click()
    await expect(saved.locator('html')).toHaveAttribute('data-print-opened', 'true')
    await readPdf(saved, [842, 595], async (pdf, text) => {
      assert.ok(pdf.numPages > 1, 'Saved view spans multiple printed pages')
      for (const expected of [view.name, 'Approved equals Yes', '201 matching records', 'Order value · Sum 319',
        'Stage · Ready · 100 records', 'Stage · Waiting · 101 records']) {
        assert.ok(text.includes(expected), `Saved-view PDF is missing ${expected}: ${text.slice(0, 400)}`)
      }
      const records = [...text.matchAll(/Visible PO-\d{3}/g)].map(match => match[0])
      assert.deepEqual(records, Array.from({ length: 201 }, (_, i) => `Visible PO-${String(i + 1).padStart(3, '0')}`))
      assert.doesNotMatch(text, /Excluded by saved filter|444444|Warehouse notes|Omitted column marker|Inspection-photo/)
    })
    await saved.close()

    for (const search of [
      { kind: 'record', appId, entityId, recordId: restrictedRecordId },
      { kind: 'view', viewId: privateView.id },
    ]) {
      await page.goto(`${h.origin}/app/records/print?${new URLSearchParams(search)}`)
      await expect(page.getByRole('button', { name: 'Read preview again' })).toBeVisible()
      await expect(page.locator('.cr-print-sheet')).toHaveCount(0)
    }
  } finally {
    await browser?.close()
    await h.close()
  }
})
