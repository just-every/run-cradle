import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { createUlid } from '../../src/core/shared/ids.ts'
import { recordsJourney } from './records-browser-journey.mjs'
import { browserCall, liveCommand } from './records-live-fixture.mjs'

export async function verifyEditorAttachments(page, ownerPage, h, records, peer, photo) {
  const { appId, entityId } = records.row.ref
  const collaborators = `/api/v1/records/bases/${appId}/collaborators`
  const assignRole = (role, version) => browserCall(ownerPage, collaborators, {
    commandId: createUlid(), principalId: peer.id, role, version, destructive: false,
  })
  await assignRole('editor', 0)

  // Recreate the permissions of an editor configured before this update.
  const membership = await h.db.prepare('SELECT policy_id FROM authority_memberships WHERE principal_id=? AND app_id=?').bind(peer.id, appId).first()
  const before = await h.db.prepare('SELECT version, rules_json FROM authority_policies WHERE id=?').bind(membership.policy_id).first()
  const previousRules = JSON.parse(before.rules_json).map(rule => ({
    ...rule, actions: rule.actions.filter(action => !['source.stage', 'upload.begin', 'upload.complete'].includes(action)),
  }))
  await h.db.prepare('UPDATE authority_policies SET rules_json=? WHERE id=?').bind(JSON.stringify(previousRules), membership.policy_id).run()
  const migration = await readFile(new URL('../../migrations/updates/9093_record_attachment_permissions.sql', import.meta.url), 'utf8')
  await h.db.prepare(migration).run()
  const after = await h.db.prepare('SELECT version FROM authority_policies WHERE id=?').bind(membership.policy_id).first()
  assert.equal(after.version, before.version + 1)
  await h.db.prepare(migration).run()
  assert.deepEqual(await h.db.prepare('SELECT version FROM authority_policies WHERE id=?').bind(membership.policy_id).first(), after)

  const j = recordsJourney(page, h.origin, '', 390)
  const upload = async () => {
    await page.getByLabel('Take photo for Inspection photo', { exact: true }).setInputFiles(photo)
    const field = page.locator('label').filter({ hasText: /^Take photo for Inspection photo$/ }).locator('..')
    const uploadResponse = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.origin === h.origin && response.request().method() === 'PUT' && /^\/api\/v1\/files\/[^/]+\/content$/.test(url.pathname)
    })
    const [response] = await Promise.all([uploadResponse, field.getByRole('button', { name: 'Upload file', exact: true }).click()])
    assert.equal(response.status(), 200, 'The editor’s photo bytes are accepted')
    await field.getByRole('button', { name: 'File verified', exact: true }).waitFor()
  }
  await page.goto(h.origin + records.path + '/' + records.qrRow.id)
  await j.action(page.getByRole('button', { name: 'Edit record', exact: true }))
  await upload()
  const updated = await j.command(page.getByRole('button', { name: 'Save record', exact: true }), 'record.patch')
  const href = await page.getByRole('link', { name: 'Open attachment', exact: true }).getAttribute('href')
  const fileId = href.split('/').at(-2)
  const fieldId = label => records.schema.fields.find(field => field.label === label).id
  const retained = await h.db.prepare('SELECT field_ids FROM evidence_files WHERE id=?').bind(fileId).first()
  assert.deepEqual(JSON.parse(retained.field_ids), [fieldId('Inspection photo')])
  const refused = await browserCall(page, '/api/v1/commands/record.patch', liveCommand({
    ref: updated.ref, changes: { [fieldId('Other photo')]: [{ fileId }] },
  }, [{ ref: updated.ref, version: updated.version }]), 400)
  assert.match(refused.message, /unavailable for this field/i)

  await page.goto(h.origin + records.path)
  await j.action(page.getByRole('button', { name: 'New record', exact: true }))
  await page.getByLabel('Asset', { exact: true }).fill('Editor inspection')
  await upload()
  const created = await j.command(page.getByRole('button', { name: 'Save record', exact: true }), 'record.create')
  await page.goto(h.origin + records.path + '/' + created.id)
  const newPhoto = await page.getByRole('link', { name: 'Open attachment', exact: true }).getAttribute('href')
  assert.ok((await (await page.request.get(h.origin + newPhoto)).body()).equals(await readFile(photo)))

  await assignRole('read-only', 1)
  await browserCall(page, '/api/v1/commands/source.stage', liveCommand({ appId, purpose: 'source' }), 403)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Edit record', exact: true })).toHaveCount(0)

  const exportPath = '/api/v1/records/base-export'
  for (const format of ['json', 'csv-set', 'xlsx']) {
    const error = await browserCall(ownerPage, exportPath, { appId, format }, 400)
    assert.match(error.message, /whole-installation archive/)
  }
  const schema = await browserCall(ownerPage, exportPath, { appId, format: 'json', includeRecords: false })
  assert.match(schema.omissions.join('\n'), /exclude 5 records/)
  const table = JSON.parse(schema.content).base.tables.find(table => table.id === entityId)
  assert.deepEqual(table.records, [])
  assert.equal(table.fields.find(field => field.id === fieldId('Inspection photo')).type, 'attachment')
}
