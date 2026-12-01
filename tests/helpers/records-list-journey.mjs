import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { createUlid } from '../../src/core/shared/ids.ts'
import { RECORD_SCHEMA_ENTITY_ID } from '../../src/domains/records/contracts.ts'
import { newField } from '../../src/ui/records/schema/templates.ts'
import { createFixtureAuth } from './base-fixture-auth.mjs'
import { recordsBrowserRuntime } from './records-browser-runtime.mjs'
import { recordsBrowserWidths } from './records-browser-widths.mjs'
import { recordsJourney } from './records-browser-journey.mjs'
import { displayAction, tableAction } from './records-table-tools.mjs'

const command = (input, expected = []) => ({ commandId: createUlid(), expected, input })

async function api(page, path, input, expected = 200) {
  const response = await page.evaluate(async ({ path, input }) => {
    const headers = { 'content-type': 'application/json' }
    if (input !== undefined) headers['x-csrf-token'] = (await (await fetch('/auth/csrf')).json()).csrfToken
    const res = await fetch(path, { method: input === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(input) })
    return { status: res.status, body: await res.json() }
  }, { path, input })
  assert.equal(response.status, expected, JSON.stringify(response.body))
  return response.body.data
}

async function seed(page, width) {
  const appId = createUlid()
  const table = (label, titleLabel, fields, parent) => {
    const title = newField(titleLabel)
    const link = parent ? {
      ...newField(parent.label === 'Projects' ? 'Parent project' : 'Parent task', 'relation'),
      relation: { ownerAppId: appId, entityId: parent.id, cardinality: 'one', onDelete: 'restrict' },
    } : null
    return { schema: { id: createUlid(), label, primaryFieldId: title.id, fields: [title, ...fields, ...(link ? [link] : [])] }, title, link }
  }
  const region = newField('Region')
  const status = newField('Status'), confidential = newField('Private estimate')
  const effort = newField('Effort')
  const projects = table('Projects', 'Project', [region])
  const tasks = table('Tasks', 'Task', [status, confidential], projects.schema)
  const subtasks = table('Subtasks', 'Subtask', [effort], tasks.schema)
  const draft = { appId, name: `Project delivery ${width}`, tables: [projects.schema, tasks.schema, subtasks.schema] }
  const preview = await api(page, '/api/v1/records/schema-preview', draft)
  await api(page, '/api/v1/commands/release.adopt', command({ kind: 'manual_schema', previewId: preview.id }))
  async function create(table, values) {
    return (await api(page, '/api/v1/commands/record.create', command(
      { appId, entityId: table.schema.id, values },
      [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: table.schema.id }, version: 1 }],
    ))).value
  }
  const projectRows = [], taskRows = [], subtaskRows = []
  for (let i = 1; i <= 3; i++) {
    const project = await create(projects, { [projects.title.id]: `Project ${i}`, [region.id]: `Region ${i}` })
    projectRows.push(project)
    for (let j = 1; j <= 4; j++) {
      const task = await create(tasks, { [tasks.title.id]: `Task ${i}.${j}`, [tasks.link.id]: project.ref, [status.id]: 'Open', [confidential.id]: `Estimate ${i}.${j}` })
      taskRows.push(task)
      for (let k = 1; k <= (j <= 2 ? 3 : 2); k++) {
        subtaskRows.push(await create(subtasks, { [subtasks.title.id]: `Subtask ${i}.${j}.${k}`, [subtasks.link.id]: task.ref, [effort.id]: `Effort ${k}` }))
      }
    }
  }
  await create(tasks, { [tasks.title.id]: 'Filtered closed task', [tasks.link.id]: projectRows[0].ref, [status.id]: 'Closed' })
  return { appId, projects, tasks, subtasks, projectRows, taskRows, subtaskRows, status, confidential }
}

async function restrictedReader(h, fixture) {
  const id = createUlid(), now = Date.now()
  await h.db.prepare('INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES(?,?,?,?,?,1)')
    .bind(id, now, now, 'Outline reader', `${id}@outline.example.test`).run()
  await h.db.prepare("INSERT INTO authority_principals(id,kind,human_id,state,initial_owner,created_at,updated_at) VALUES(?,'human',?,'active',0,?,?)")
    .bind(id, id, now, now).run()
  const base = '/api/v1/records/bases/' + fixture.appId + '/collaborators'
  const csrf = await (await fetch(h.origin + '/auth/csrf', { headers: { cookie: h.cookie } })).json()
  const response = await fetch(h.origin + base, {
    method: 'POST', headers: { cookie: h.cookie, origin: h.origin, 'x-csrf-token': csrf.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: createUlid(), principalId: id, role: 'read-only', destructive: false, version: 0 }),
  })
  assert.equal(response.status, 200, await response.text())
  const original = await h.db.prepare('SELECT policy_id FROM authority_memberships WHERE principal_id=? AND app_id=?').bind(id, fixture.appId).first()
  const policyId = original.policy_id
  const policy = await h.db.prepare('SELECT rules_json FROM authority_policies WHERE id=?').bind(policyId).first()
  const rules = JSON.parse(policy.rules_json)
  for (const rule of rules.filter(item => item.entityId === fixture.tasks.schema.id)) {
    rule.rows = { kind: 'condition', fieldId: fixture.tasks.title.id, op: 'ne', value: 'Task 1.1' }
    rule.readableFields = rule.readableFields.filter(fieldId => fieldId !== fixture.confidential.id)
  }
  // Keep the native readonly collaborator role while applying a narrower row/field policy for the fixture.
  await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?')
    .bind(JSON.stringify(rules), policyId).run()
  const auth = await createFixtureAuth(h.db, { appOrigin: h.origin, sessionSecret: 'test-only-records-session-secret-at-least-32-characters', mode: 'development' }, id)
  return (await auth.signIn(id)).cookie
}

async function saveView(page, j, f) {
  await tableAction(page, 'Save view')
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Save this work view' }) })
  await form.getByLabel('Name', { exact: true }).fill('Delivery outline')
  await form.getByLabel('Display', { exact: true }).selectOption('list')
  const root = form.getByRole('group', { name: 'Top level · Projects', exact: true })
  await root.getByRole('button', { name: 'Add sort', exact: true }).click()
  await root.getByLabel('Sort direction').selectOption('desc')
  await form.getByRole('button', { name: 'Add child level', exact: true }).click()
  await form.getByLabel('Child table and parent link').selectOption(f.tasks.link.id)
  const tasks = form.getByRole('group', { name: 'Level 2 · Tasks', exact: true })
  await tasks.getByRole('checkbox', { name: 'Status', exact: true }).uncheck()
  await tasks.getByText('Filter records', { exact: true }).click()
  await tasks.getByRole('button', { name: 'Add condition', exact: true }).click()
  await tasks.getByLabel('Field', { exact: true }).selectOption(f.status.id)
  await tasks.getByRole('group', { name: 'Conditions', exact: true }).getByLabel('Status', { exact: true }).fill('Open')
  await tasks.getByRole('button', { name: 'Add sort', exact: true }).click()
  await tasks.getByLabel('Sort direction').selectOption('desc')
  await form.getByRole('button', { name: 'Add child level', exact: true }).click()
  await form.getByLabel('Child table and parent link').selectOption(f.subtasks.link.id)
  const subtasks = form.getByRole('group', { name: 'Level 3 · Subtasks', exact: true })
  await subtasks.getByRole('button', { name: 'Add sort', exact: true }).click()
  await subtasks.getByLabel('Sort direction').selectOption('desc')
  await form.getByLabel('Who can use this view').selectOption('app')
  return j.command(form.getByRole('button', { name: 'Save view', exact: true }), 'view.save')
}

function row(page, title) {
  return page.locator('.cr-list-row').filter({ has: page.getByRole('link', { name: title, exact: true }) })
}

const branch = (page, table, parent) => row(page, parent).locator('xpath=..').getByRole('list', { name: table, exact: true }).first()
const toggle = (page, title) => page.getByRole('button', { name: `Expand ${title}`, exact: true }).click()
async function signIn(context, origin, cookie) {
  const separator = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }])
}

async function selfLinkedOutline(page, j, otherBase) {
  const appId = createUlid(), entityId = createUlid()
  const title = newField('Work item'), note = newField('Notes')
  const parent = { ...newField('Parent row', 'relation'), relation: { ownerAppId: appId, entityId, cardinality: 'one', onDelete: 'restrict' } }
  const preview = await api(page, '/api/v1/records/schema-preview', {
    appId, name: 'Work hierarchy', tables: [{ id: entityId, label: 'Work items', primaryFieldId: title.id, fields: [title, note, parent] }],
  })
  await api(page, '/api/v1/commands/release.adopt', command({ kind: 'manual_schema', previewId: preview.id }))
  async function create(name, ancestor) {
    return (await api(page, '/api/v1/commands/record.create', command(
      { appId, entityId, values: { [title.id]: name, [note.id]: `Notes for ${name}`, [parent.id]: ancestor?.ref ?? null } },
      [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: entityId }, version: 1 }],
    ))).value
  }
  const phase = await create('Phase A')
  const work = await create('Work A', phase)
  const detail = await create('Detail A', work)
  const aside = await create('Phase B')
  await page.goto(new URL(`/app/records/${appId}/${entityId}`, page.url()).href)
  await tableAction(page, 'Save view')
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Save this work view' }) })
  await form.getByLabel('Name', { exact: true }).fill('Work outline')
  await form.getByLabel('Display', { exact: true }).selectOption('list')
  const root = form.getByRole('group', { name: 'Top level · Work items', exact: true })
  await root.getByRole('button', { name: 'Add sort', exact: true }).click()
  await form.getByRole('button', { name: 'Add child level', exact: true }).click()
  await form.getByLabel('Child table and parent link').selectOption(parent.id)
  await form.getByRole('group', { name: 'Level 2 · Work items', exact: true }).getByRole('checkbox', { name: 'Notes', exact: true }).uncheck()
  const view = await j.command(form.getByRole('button', { name: 'Save view', exact: true }), 'view.save')
  assert.equal(view.listLevels.length, 4)
  await displayAction(page, view.name)
  const top = page.getByRole('list', { name: 'Work items', exact: true }).first().locator(':scope > li > .cr-list-row .cr-list-title')
  await expect(top).toHaveText(['Phase A', 'Phase B'])
  await toggle(page, 'Phase A')
  await expect(row(page, 'Work A')).toBeVisible()
  await expect(row(page, 'Work A').getByText('Notes for Work A', { exact: true })).toHaveCount(0)
  await toggle(page, 'Work A')
  await expect(row(page, 'Detail A').getByText('Notes for Detail A', { exact: true })).toBeVisible()

  const route = `/api/v1/views/${view.id}/list-branch`
  await api(page, route, { path: [work.id] }, 404)
  await api(page, route, { path: [otherBase.projectRows[0].id] }, 404)
  await api(page, '/api/v1/commands/record.patch', command({
    ref: phase.ref, listMove: { viewId: view.id, source: [phase.id], destination: [phase.id, work.id, detail.id] },
  }, [{ ref: phase.ref, version: phase.version }]), 400)
  await api(page, '/api/v1/commands/record.patch', command({
    ref: aside.ref, listMove: { viewId: view.id, source: [aside.id], destination: [otherBase.projectRows[0].id] },
  }, [{ ref: aside.ref, version: aside.version }]), 404)

  await row(page, 'Phase B').getByRole('button', { name: 'Move Phase B', exact: true }).click()
  const indented = await j.command(row(page, 'Phase B').getByRole('button', { name: 'Indent Phase B', exact: true }), 'record.patch')
  assert.deepEqual(indented.fields[parent.id].value, phase.ref)
  await expect(top).toHaveText(['Phase A'])
  await expect(branch(page, 'Work items', 'Phase A').getByRole('link', { name: 'Phase B', exact: true })).toBeVisible()
  await row(page, 'Work A').getByRole('button', { name: 'Move Work A', exact: true }).click()
  const outdented = await j.command(row(page, 'Work A').getByRole('button', { name: 'Outdent Work A', exact: true }), 'record.patch')
  assert.equal(outdented.fields[parent.id].value, null)
  await page.reload()
  await displayAction(page, view.name)
  await expect(top).toHaveText(['Phase A', 'Work A'])
  await expect(branch(page, 'Work items', 'Phase A').getByRole('link', { name: 'Phase B', exact: true })).toBeVisible()
  const nested = await api(page, route, { path: [work.id] })
  assert.deepEqual(nested.records.items.map(record => record.id), [detail.id])
  const csv = await api(page, '/api/v1/records/export-csv', { appId, entityId, viewId: view.id, query: {} })
  assert.equal(csv.count, 2)
  assert.match(csv.csv, /Phase A/)
  assert.match(csv.csv, /Work A/)
  assert.doesNotMatch(csv.csv, /Phase B|Detail A/)
}

export async function listBrowserJourney() {
  const output = '.private/records-list'
  await mkdir(output, { recursive: true })
  let h, browser
  try {
    h = await recordsBrowserRuntime(0)
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) })
    for (const width of recordsBrowserWidths([1440, 390])) {
      const viewport = { width, height: width === 390 ? 844 : 1000 }
      const context = await browser.newContext({ viewport }), reader = await browser.newContext({ viewport })
      try {
        await signIn(context, h.origin, h.cookie)
        const page = await context.newPage(), j = recordsJourney(page, h.origin, output, width)
        await page.goto(h.origin + '/app/records')
        const f = await seed(page, width)
        const url = `${h.origin}/app/records/${f.appId}/${f.projects.schema.id}`
        await page.goto(url)
        const view = await saveView(page, j, f)
        assert.deepEqual(view.listLevels.map(level => level.entityId), [f.tasks.schema.id, f.subtasks.schema.id])
        await displayAction(page, view.name)
        await expect(page.getByText('List · 3 records', { exact: true })).toBeVisible()
        await expect(page.getByRole('list', { name: 'Projects', exact: true }).locator(':scope > li > .cr-list-row .cr-list-title'))
          .toHaveText(['Project 3', 'Project 2', 'Project 1'])
        await toggle(page, 'Project 1')
        await toggle(page, 'Project 2')
        await toggle(page, 'Project 3')
        for (let i = 1; i <= 3; i++) {
          const taskList = branch(page, 'Tasks', `Project ${i}`)
          await expect(taskList.locator(':scope > li > .cr-list-row .cr-list-title')).toHaveText([4, 3, 2, 1].map(j => `Task ${i}.${j}`))
          await expect(row(page, `Project ${i}`).getByText(`Region ${i}`, { exact: true })).toBeVisible()
          await expect(row(page, `Task ${i}.1`).getByText(`Estimate ${i}.1`, { exact: true })).toBeVisible()
          await expect(row(page, `Task ${i}.1`).getByText('Status', { exact: true })).toHaveCount(0)
          for (let j = 1; j <= 4; j++) {
            await toggle(page, `Task ${i}.${j}`)
            const sub = branch(page, 'Subtasks', `Task ${i}.${j}`).locator(':scope > li > .cr-list-row .cr-list-title')
            await expect(sub).toHaveText(Array.from({ length: j <= 2 ? 3 : 2 }, (_, k) => `Subtask ${i}.${j}.${k + 1}`).reverse())
          }
        }
        await expect(page.getByText('4 · Tasks', { exact: true })).toHaveCount(3)
        await expect(page.getByText('3 · Subtasks', { exact: true })).toHaveCount(6)
        await expect(page.getByText('2 · Subtasks', { exact: true })).toHaveCount(6)
        await expect(page.getByText('Filtered closed task', { exact: true })).toHaveCount(0)
        await expect(row(page, 'Subtask 1.1.1').getByText('Effort 1', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Collapse Project 3', exact: true }).click()
        await j.capture('linked-outline')
        await page.getByRole('button', { name: 'Collapse Project 2', exact: true }).click()
        for (const task of [1, 3, 4]) await page.getByRole('button', { name: `Collapse Task 1.${task}`, exact: true }).click()

        const taskBranch = row(page, 'Task 1.2').locator('xpath=..')
        await taskBranch.getByRole('button', { name: 'Add child', exact: true }).click()
        const create = taskBranch.locator('form')
        await create.getByLabel('Subtask', { exact: true }).fill('Follow-up subtask')
        const added = await j.command(create.getByRole('button', { name: 'Save record', exact: true }), 'record.create')
        assert.deepEqual(added.fields[f.subtasks.link.id].value, f.taskRows[1].ref)
        await expect(taskBranch.getByRole('link', { name: 'Follow-up subtask', exact: true })).toBeVisible()

        const addedRow = row(page, 'Follow-up subtask')
        await addedRow.getByRole('button', { name: 'Edit Effort', exact: true }).click()
        await addedRow.getByLabel('Effort', { exact: true }).fill('Effort revised')
        const patched = await j.command(addedRow.getByRole('button', { name: 'Save cell', exact: true }), 'record.patch')
        const effortField = f.subtasks.schema.fields.find(field => field.label === 'Effort')
        assert.equal(patched.fields[effortField.id].value, 'Effort revised')
        await expect(addedRow.getByText('Effort revised', { exact: true })).toBeVisible({ timeout: 15_000 })
        await page.getByRole('button', { name: 'Collapse Task 1.2', exact: true }).click()

        const moving = row(page, 'Task 1.4').getByRole('button', { name: 'Move Task 1.4', exact: true })
        if (width === 1440) {
          // Keep the source and the destination visible during the native drag.
          const target = row(page, 'Project 2')
          await target.scrollIntoViewIfNeeded()
          await moving.scrollIntoViewIfNeeded()
          const box = await target.boundingBox()
          assert.ok(box)
          const pending = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/record.patch'))
          await moving.hover()
          await page.mouse.down()
          await page.mouse.move(box.x + 20, box.y + 16, { steps: 10 })
          await page.mouse.move(box.x + 24, box.y + 16)
          await page.mouse.up()
          const moved = await pending
          assert.equal(moved.status(), 200, await moved.text())
        } else {
          await moving.click()
          await row(page, 'Task 1.4').getByRole('radio', { name: 'Project 2', exact: true }).check()
          await j.command(row(page, 'Task 1.4').getByRole('button', { name: 'Move record', exact: true }), 'record.patch')
        }
        await toggle(page, 'Project 2')
        await expect(branch(page, 'Tasks', 'Project 2').getByRole('link', { name: 'Task 1.4', exact: true })).toBeVisible()
        await expect(branch(page, 'Tasks', 'Project 1').getByRole('link', { name: 'Task 1.4', exact: true })).toHaveCount(0)
        await page.reload()
        await displayAction(page, view.name)
        await expect(branch(page, 'Tasks', 'Project 2').getByRole('link', { name: 'Task 1.4', exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Expand Project 3', exact: true })).toBeVisible()
        const detail = await api(page, `/api/v1/apps/${f.appId}/entities/${f.tasks.schema.id}/records/${f.taskRows[3].id}`)
        assert.deepEqual(detail.record.fields[f.tasks.link.id].value, f.projectRows[1].ref)
        const exported = JSON.parse((await api(page, '/api/v1/records/base-export', { appId: f.appId, format: 'json' })).content)
        assert.deepEqual(exported.base.views.find(item => item.id === view.id).listLevels, view.listLevels)

        await signIn(reader, h.origin, await restrictedReader(h, f))
        const limited = await reader.newPage()
        await limited.goto(url)
        await displayAction(limited, view.name)
        await expect(limited.getByRole('button', { name: 'Expand Project 1', exact: true })).toBeVisible()
        await toggle(limited, 'Project 1')
        await expect(limited.getByText('2 · Tasks', { exact: true })).toBeVisible()
        await expect(branch(limited, 'Tasks', 'Project 1').getByRole('link')).toHaveText(['Task 1.3', 'Task 1.2'])
        await expect(limited.getByText('Private estimate', { exact: true })).toHaveCount(0)
        await expect(limited.getByRole('button', { name: /^Move / })).toHaveCount(0)
        await expect(limited.getByRole('button', { name: 'Add child', exact: true })).toHaveCount(0)
        const route = `/api/v1/views/${view.id}/list-branch`
        const projected = await api(limited, route, { path: [f.projectRows[0].id] })
        assert.deepEqual(projected.records.total, { kind: 'exact', value: 2 })
        assert.equal(projected.schema.fields.some(field => field.id === f.confidential.id), false)
        const visibleTask = projected.records.items[0]
        await api(limited, '/api/v1/commands/record.patch', command({
          ref: visibleTask.ref, changes: { [f.tasks.link.id]: f.projectRows[1].ref },
        }, [{ ref: visibleTask.ref, version: visibleTask.version }]), 403)
        await api(limited, route, { path: [f.projectRows[0].id, f.taskRows[0].id] }, 404)
        await api(limited, route, { path: [f.projectRows[1].id, f.taskRows[1].id] }, 404)
        await toggle(limited, 'Task 1.2')
        await expect(limited.getByText('4 · Subtasks', { exact: true })).toBeVisible()
        await expect(limited.getByText(/^Subtask 1\.1\./)).toHaveCount(0)
        const { id: _id, version: _version, createdAt: _created, updatedAt: _updated, ...definition } = view
        const privateFilter = {
          ...definition, name: 'Outline with linked filter',
          formatting: [{ target: 'row', color: 'mint', filter: { kind: 'condition', fieldId: f.projects.title.id, op: 'eq', value: 'Project 1' } }],
          listLevels: [definition.listLevels[0], {
            ...definition.listLevels[1], filter: { kind: 'condition', fieldId: f.subtasks.link.id, op: 'eq', value: f.taskRows[0].ref },
          }],
        }
        const guardedView = (await api(page, '/api/v1/commands/view.save', command({ view: privateFilter }, [
          { ref: { appId: f.appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: f.projects.schema.id }, version: 1 },
        ]))).value
        const limitedView = await api(limited, `/api/v1/views/${guardedView.id}`)
        assert.deepEqual(limitedView.listLevels.map(level => level.entityId), [f.tasks.schema.id])
        assert.ok(!JSON.stringify(limitedView).includes(f.taskRows[0].id))
        await limited.reload()
        await displayAction(limited, guardedView.name)
        await expect(row(limited, 'Project 1')).toHaveAttribute('data-view-color', 'mint')
        await selfLinkedOutline(page, j, f)
      } finally { await context.close(); await reader.close() }
    }
  } finally { await browser?.close(); await h?.close() }
}
