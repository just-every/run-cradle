import assert from 'node:assert/strict'
import { createUlid } from '../../src/core/shared/ids.ts'
import { newField } from '../../src/ui/records/schema/templates.ts'
import { createFixtureAuth } from './base-fixture-auth.mjs'

export async function savedViewLinksFixture(h) {
  const { origin, cookie, db } = h
  const getCsrf = async cookie => (await (await fetch(origin + '/auth/csrf', { headers: { cookie } })).json()).csrfToken
  const csrf = await getCsrf(cookie)
  const appId = createUlid(), entityId = createUlid()
  const title = newField('Order'), dispatch = newField('Dispatch flag'), region = newField('Region')
  const notes = newField('Owner notes'), internal = newField('Internal cost'), amount = newField('Amount', 'number')
  const fields = [title, dispatch, region, notes, internal, amount]
  const operator = (path, input, method = input === undefined ? 'GET' : 'POST') => fetch(origin + path, {
    method, headers: { cookie, origin, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  })
  async function call(path, input) {
    const response = await operator(path, input)
    assert.equal(response.status, 200, await response.clone().text())
    return (await response.json()).data
  }
  async function command(action, input, expected = []) {
    const receipt = await call('/api/v1/commands/' + action, { commandId: createUlid(), expected, input })
    assert.equal(receipt.state, 'committed')
    return receipt.value
  }
  const preview = await call('/api/v1/records/schema-preview', {
    appId, name: 'Fulfilment', tables: [{ id: entityId, label: 'Orders', primaryFieldId: title.id, fields }],
  })
  await command('release.adopt', { kind: 'manual_schema', previewId: preview.id })
  const schema = await call(`/api/v1/apps/${appId}/entities/${entityId}`)
  const expectedSchema = [{ ref: { appId, entityId: '00000000000000000000000001', recordId: entityId }, version: schema.version }]
  const add = (label, flag, area, quantity) => command('record.create', { appId, entityId, values: {
    [title.id]: label, [dispatch.id]: flag, [region.id]: area, [notes.id]: 'Deselect this note', [internal.id]: 'Hidden invoice value', [amount.id]: quantity,
  } }, expectedSchema)
  const original = await add('Acme <Warehouse>', 'ready', 'local', '2')
  await add('OMIT_VIEW_FILTER', 'hold', 'local', '1')
  await add('OMIT_ISSUER_SCOPE', 'ready', 'restricted', '3')
  await add('READ_WITHOUT_EXPORT', 'ready', 'read only', '4')
  for (let n = 5; n < 54; n++) await add(`Dispatch order ${n}`, 'ready', 'local', String(n))
  await add('On the second page', 'ready', 'local', '54')

  const definition = { appId, entityId, name: 'Dispatch schedule', display: 'grid',
    fields: [title.id, amount.id, notes.id], filter: { kind: 'condition', fieldId: dispatch.id, op: 'eq', value: 'ready' },
    sort: [{ fieldId: amount.id, direction: 'asc' }], groupBy: [], layout: { titleFieldId: title.id }, visibility: 'app', shipped: false }
  const view = await command('view.save', { view: definition }, expectedSchema)
  const manager = `/api/v1/views/${view.id}/share-links`
  const policy = await db.prepare('SELECT id,rules_json FROM authority_policies WHERE app_id=?').bind(appId).first()
  const rules = JSON.parse(policy.rules_json).flatMap(rule => {
    if (rule.entityId !== entityId) return [rule]
    const ruleFor = (purpose, value) => ({ ...rule, id: createUlid(), purposes: [purpose],
      rows: { kind: 'condition', fieldId: region.id, op: 'ne', value } })
    return [ruleFor('read', 'restricted'), { ...ruleFor('export', 'read only'), rows: { kind: 'all', conditions: [
      ruleFor('export', 'read only').rows, ruleFor('export', 'restricted').rows,
    ] } }, { ...rule, purposes: (rule.purposes ?? []).filter(p => p !== 'read' && p !== 'export') }]
  })

  async function otherOperator() {
    const id = createUlid(), now = Date.now()
    await db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)')
      .bind(id, now, now, 'Other View Editor', 'other-view-editor@example.test').run()
    await db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)")
      .bind(id, id, now, now).run()
    const auth = await createFixtureAuth(db, { appOrigin: origin, sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development' }, id)
    const member = await auth.signIn()
    await call(`/api/v1/records/bases/${appId}/collaborators`, { commandId: createUlid(), principalId: id, role: 'editor', destructive: false, version: 0 })
    return { cookie: member.cookie, origin, 'x-csrf-token': member.csrf, 'content-type': 'application/json' }
  }
  async function narrowIssuerScope() {
    await db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules), policy.id).run()
  }
  async function publish(input) {
    const response = await operator(manager, input)
    assert.equal(response.status, 200, 'Publishing a saved-view link succeeds')
    return (await response.json()).data
  }
  return { appId, entityId, definition, view, original, title, internal, amount, manager, operator, command, expectedSchema, otherOperator, narrowIssuerScope, publish }
}
