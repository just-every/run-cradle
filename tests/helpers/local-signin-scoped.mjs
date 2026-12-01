import assert from 'node:assert/strict'

async function scopedLink(copy, persona, origin) {
  const { stdout } = await copy.rer(['dev', '--as', persona, '--non-interactive'])
  const ready = stdout.split('\n').flatMap(line => {
    try { const event = JSON.parse(line); return event.event === 'ready' ? [event] : [] }
    catch { return [] }
  }).at(-1)
  assert.equal(ready?.url, origin, 'The persona uses the running checkout')
  assert.equal(ready?.signedInAs, persona === 'signed-out' ? null : persona)
  assert.ok(typeof ready?.openUrl === 'string', 'The CLI announces a scoped browser entry')
  return ready.openUrl
}

async function openEntry(page, link) {
  try { await page.goto(link) }
  catch { throw new Error('Chromium could not open the private scoped entry') }
}

export async function verifyScopedLocalEntry(copy, browser, owner, origin) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await openEntry(page, await scopedLink(copy, 'admin@dev.localhost', origin))
    await page.waitForURL(origin + '/app')
    assert.equal((await context.request.get(origin + '/auth/session')).status(), 200)
    assert.equal((await context.request.get(origin + '/__dev/personas')).status(), 404, 'A scoped session cannot switch personas')

    await openEntry(page, await scopedLink(copy, 'signed-out', origin))
    await page.waitForURL(origin + '/')
    await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor()
    assert.equal((await context.request.get(origin + '/auth/session')).status(), 401)
    assert.equal((await owner.request.get(origin + '/auth/session')).status(), 200, 'Another context retains its owner session')
  } finally {
    await context.close()
  }
}
