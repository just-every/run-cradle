import assert from 'node:assert/strict'
import { createUlid } from '../../src/core/shared/ids.ts'
import { newField } from '../../src/ui/records/schema/templates.ts'
import { createFixtureAuth } from './base-fixture-auth.mjs'

export async function interfaceFixture(h) {
  const appId = createUlid(), entityId = createUlid(), root = '/api/v1/apps/' + appId
  const title = newField('Order'), queue = newField('Queue'), note = newField('Delivery note'), secret = newField('Private margin')
  const people = {
    creator: { id: createUlid(), name: 'Interface Creator' },
    member: { id: createUlid(), name: 'Selected Member' },
    unselected: { id: createUlid(), name: 'Unselected Member' },
    outsider: { id: createUlid(), name: 'Outside Operator' },
  }

  async function request(cookie, path, input) {
    const headers = { cookie, origin: h.origin }
    if (input !== undefined) {
      const csrf = await fetch(h.origin + '/auth/csrf', { headers })
      headers['x-csrf-token'] = (await csrf.json()).csrfToken
      headers['content-type'] = 'application/json'
    }
    return fetch(h.origin + path, { method: input === undefined ? 'GET' : 'POST', headers,
      ...(input === undefined ? {} : { body: JSON.stringify(input) }) })
  }
  async function call(cookie, path, input) {
    const response = await request(cookie, path, input)
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    return body.data
  }

  const time = Date.now()
  for (const [key, person] of Object.entries(people)) {
    await h.db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)')
      .bind(person.id, time, time, person.name, key + '@interfaces.example.test').run()
    await h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)")
      .bind(person.id, person.id, time, time).run()
  }
  const auth = await createFixtureAuth(h.db, { appOrigin: h.origin,
    sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development' }, people.creator.id)
  for (const person of Object.values(people)) person.cookie = (await auth.signIn(person.id)).cookie

  const preview = await call(h.cookie, '/api/v1/records/schema-preview', {
    appId, name: 'Purchasing', tables: [{ id: entityId, label: 'Orders', primaryFieldId: title.id, fields: [title, queue, note, secret] }],
  })
  await call(h.cookie, '/api/v1/commands/release.adopt', {
    commandId: createUlid(), expected: [], input: { kind: 'manual_schema', previewId: preview.id },
  })
  const schema = await call(h.cookie, root + '/entities/' + entityId)
  const expected = [{ ref: { appId, entityId: '00000000000000000000000001', recordId: entityId }, version: schema.version }]
  async function record(name, state) {
    const result = await call(h.cookie, '/api/v1/commands/record.create', {
      commandId: createUlid(), expected, input: { appId, entityId,
        values: { [title.id]: name, [queue.id]: state, [note.id]: 'Use the side entrance', [secret.id]: 'Reserved internal amount' } },
    })
    return result.value.id
  }
  const visible = await record('Maple Supplies', 'Open'), hidden = await record('Policy hidden order', 'Open'),
    filtered = await record('Closed order', 'Closed')
  async function grid(name, filter) {
    return (await call(h.cookie, '/api/v1/commands/view.save', {
      commandId: createUlid(), expected, input: { view: {
        appId, entityId, name, display: 'grid', fields: [title.id, secret.id], filter, sort: [], groupBy: [],
        layout: { titleFieldId: title.id }, visibility: 'app', shipped: false,
      } },
    })).value.id
  }
  const openGrid = await grid('Open orders', { kind: 'condition', fieldId: queue.id, op: 'eq', value: 'Open' })
  const allGrid = await grid('All orders', { kind: 'all', conditions: [] })

  for (const key of ['creator', 'member', 'unselected']) {
    await call(h.cookie, '/api/v1/records/bases/' + appId + '/collaborators', {
      commandId: createUlid(), principalId: people[key].id, role: key === 'creator' ? 'creator' : 'read-only', version: 0,
    })
  }
  // Install a real row and field policy on the audience member's native membership.
  const policy = await h.db.prepare(`SELECT p.id, p.rules_json FROM authority_memberships m
    JOIN authority_policies p ON p.id=m.policy_id WHERE m.app_id=? AND m.principal_id=?`).bind(appId, people.member.id).first()
  const rules = JSON.parse(policy.rules_json), rule = rules.find(rule => rule.entityId === entityId)
  rule.rows = { kind: 'condition', fieldId: title.id, op: 'ne', value: 'Policy hidden order' }
  rule.readableFields = [title.id, queue.id, note.id]
  await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(rules), policy.id).run()
  return { appId, entityId, root, people, openGrid, allGrid, title, queue, note, secret, visible, hidden, filtered, request, call }
}
