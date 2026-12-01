import { AdmissionError } from '../../admission/errors'
import { and } from '../../admission/sql.server'
import { guestScope } from '../../authority/guests.server'
import { principalGuards } from '../../authority/guards.server'
import { readOnlyContext } from '../../authority/policy.server'
import type { RequestContext } from '../../authority/ports'
import { encodeCsvRecord } from '../../portability/csv'
import type { Field, RecordRow, View } from '../contracts'
import { displayCsvLabels, displayCsvValue } from '../csv-display.server'
import { filterFields } from '../filter.server'
import { assertGuards } from '../fence.server'
import type { createRecordServices } from '../service.server'
import { sharedViewCursor } from './cursor.server'
import type { SharedViewPage } from './contracts'
import { publication, unavailable, viewFence, viewLinkCredentials, type CreateLinkInput } from './credentials.server'
import { hasUnlock, passwordMatches, unlockCookie } from './password.server'

const pageSize = 50
const csvByteLimit = 10 * 1024 * 1024
const deniedCodes = ['forbidden', 'not_found', 'grant_expired', 'grant_revoked']
const csvEncoder = new TextEncoder()

function displayCell(field: Field, row: RecordRow, legacy: boolean) {
  const cell = row.fields[field.id]
  if (cell?.state !== 'value' || cell.value === null) return ''
  const type = field.resultElementType ?? field.resultType ?? field.type
  if (type === 'relation' || type === 'attachment') {
    const count = Array.isArray(cell.value) ? cell.value.length : 1
    return count ? `${count} ${type === 'relation' ? 'linked' : 'attached'}` : ''
  }
  if (legacy && type === 'multi_select' && Array.isArray(cell.value) && cell.value.every(value => typeof value === 'string')) {
    return displayCsvLabels(cell.value as string[])
  }
  return displayCsvValue(field, cell.value)
}

const queryFields = (view: View) => [...filterFields(view.filter), ...view.sort.map(item => item.fieldId), ...view.groupBy]

function safeCsv(text: string) {
  if (/^-\d+(?:\.\d+)?$/.test(text)) return text
  return /^[\t\r\n]|^\s*[=+@-]/.test(text) ? "'" + text : text
}

export function createViewShares(db: D1Database, services: ReturnType<typeof createRecordServices>,
  config: { appOrigin: string; sessionSecret: string }, rate: (key: string, limit: number, window: number) => Promise<void>) {
  const { metadata, policy, descriptors, reader } = services
  const credentials = viewLinkCredentials(db, config.appOrigin)
  const publicCursor = sharedViewCursor(config.sessionSecret)

  async function owner(ctx: RequestContext, viewId: string) {
    const principal = ctx.principal
    if (principal.kind !== 'human' || !principal.sessionId || !principal.baseSessionId || principal.credentialId || await guestScope(db, principal.id)) {
      throw new AdmissionError('forbidden', 'A native operator session is required.')
    }
    const view = await metadata.readView(ctx, viewId)
    if (!view.access?.canShare) throw new AdmissionError('forbidden', 'Only the view owner may manage its links.')
    const scope = await policy.scope(ctx, { appId: view.appId, entityId: view.entityId, purpose: 'read' })
    const guards = [...principalGuards(ctx), ...scope.currentAuthorityGuards, viewFence(view, principal.id)]
    return { view, guards }
  }

  async function create(ctx: RequestContext, viewId: string, input: CreateLinkInput) {
    const { view, guards } = await owner(ctx, viewId)
    if (input.fieldIds.some(id => !view.fields.includes(id))) {
      throw new AdmissionError('validation', 'Select columns visible in the saved view.')
    }
    if (input.allowCsv) {
      const scope = await policy.scope(ctx, { appId: view.appId, entityId: view.entityId, purpose: 'export' })
      if ([...input.fieldIds, ...queryFields(view)].some(id => !scope.readableFieldIds.includes(id))) {
        throw new AdmissionError('forbidden', 'Your export permissions do not include every selected column or a field used to filter, sort or group this view.')
      }
      guards.push(...scope.currentAuthorityGuards)
    }
    return credentials.create(ctx, publication(view, descriptors.get(view.appId, view.entityId).schema), input, guards)
  }

  async function current(token: string) {
    const link = await credentials.lookup(token)
    const ctx = readOnlyContext(link.ctx)
    const { viewId, appId, entityId, allowCsv, fieldIds, viewVersion, schemaVersion, physicalRevision } = link.scope
    const view = await metadata.readView(ctx, viewId)
    const { schema, legacy } = descriptors.get(appId, entityId)
    if (view.version !== viewVersion || schema.version !== schemaVersion || schema.physicalRevision !== physicalRevision) throw unavailable()
    const read = await policy.scope(ctx, { appId, entityId, purpose: 'read' })
    // An exportable link uses the same intersection for both surfaces. Export policy
    // can further narrow the page and never expands what the issuer can read.
    const exp = allowCsv ? await policy.scope(ctx, { appId, entityId, purpose: 'export' }) : null
    const fields = fieldIds.flatMap(id => {
      const field = schema.fields.find(field => field.id === id)
      return field && view.fields.includes(id) && (!exp || exp.readableFieldIds.includes(id)) ? [field] : []
    })
    if (!fields.length || exp && queryFields(view).some(id => !exp.readableFieldIds.includes(id))) throw unavailable()
    const scope = {
      ...read,
      unrestrictedRows: !!read.unrestrictedRows && (!exp || !!exp.unrestrictedRows),
      readableFieldIds: exp ? read.readableFieldIds.filter(id => exp.readableFieldIds.includes(id)) : read.readableFieldIds,
      ...(exp ? { rowPredicate: and(read.rowPredicate, exp.rowPredicate),
        cursorPredicate: and(read.cursorPredicate ?? read.rowPredicate, exp.cursorPredicate ?? exp.rowPredicate) } : {}),
      currentAuthorityGuards: [...new Set([...read.currentAuthorityGuards, ...(exp?.currentAuthorityGuards ?? []), ...link.guards])],
    }
    // Use D1's guard evaluator at the response boundary; a changed publication
    // has the same public result as a missing credential.
    async function check() {
      try { await assertGuards(db, scope.currentAuthorityGuards) }
      catch (error) { if (error instanceof AdmissionError && error.code === 'version_conflict') throw unavailable(); throw error }
    }
    await check()
    return { link, view, ctx, scope, fields, check, legacy: !!legacy }
  }

  async function publicAccess(token: string) {
    try { return await current(token) }
    catch (error) {
      if (error instanceof Error && 'code' in error && deniedCodes.includes(String(error.code))) throw unavailable()
      throw error
    }
  }

  async function unlock(request: Request, token: string, password: string) {
    const { link, check } = await publicAccess(token)
    if (!link.scope.password) throw unavailable()
    await rate(`view-share:${link.id}:${request.headers.get('CF-Connecting-IP') ?? 'local'}`, 20, 15 * 60 * 1000)
    if (!await passwordMatches(password, link.scope.password)) throw new AdmissionError('signed_out', 'Incorrect password.')
    const cookie = await unlockCookie(token, link.id, link.expiry, config.appOrigin, config.sessionSecret)
    await check()
    return cookie
  }

  function query({ view, ctx, scope, fields }: Pick<Awaited<ReturnType<typeof current>>, 'view' | 'ctx' | 'scope' | 'fields'>, cursor?: string) {
    return reader.query(ctx, scope, { fields: fields.map(field => field.id), filter: view.filter,
      sort: view.sort, groupBy: view.groupBy, limit: pageSize, cursor }, 'read', { includeActions: false })
  }

  async function read(request: Request, token: string, cursor?: string): Promise<SharedViewPage | null> {
    const { link, view, ctx, scope, fields, check, legacy } = await publicAccess(token)
    if (link.scope.password && !await hasUnlock(request, link.id, config.sessionSecret)) return null
    const page = await query({ view, ctx, scope, fields }, cursor ? await publicCursor.decode(link.id, cursor) : undefined)
    const nextCursor = page.nextCursor ? await publicCursor.encode(link.id, page.nextCursor) : null
    const rows = page.items.map(row => fields.map(field => displayCell(field, row, legacy)))
    await check()
    return { name: view.name, columns: fields.map(field => field.label), rows, nextCursor, allowCsv: link.scope.allowCsv }
  }

  async function csv(request: Request, token: string) {
    const { link, view, ctx, scope, fields, check, legacy } = await publicAccess(token)
    if (link.scope.password && !await hasUnlock(request, link.id, config.sessionSecret)) {
      throw new AdmissionError('signed_out', 'Enter the shared-view password first.')
    }
    if (!link.scope.allowCsv) throw new AdmissionError('forbidden', 'CSV downloads are disabled for this link.')
    const revision = await reader.revision(), parts: string[] = []
    let cursor: string | undefined, size = 0
    function append(row: string[]) {
      const line = encodeCsvRecord(row.map(safeCsv))
      size += csvEncoder.encode(line).length
      if (size > csvByteLimit) throw new AdmissionError('upload_rejected', 'This shared view exceeds the 10 MiB CSV download limit.')
      parts.push(line)
    }
    append(fields.map(field => field.label))
    do {
      const page = await query({ view, ctx, scope, fields }, cursor)
      if (page.total.kind === 'at_least') throw new AdmissionError('capacity_limit', 'A shared CSV can contain at most 10,000 rows.')
      for (const row of page.items) append(fields.map(field => displayCell(field, row, legacy)))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    if (revision !== await reader.revision()) throw new AdmissionError('stale_cursor', 'Records changed during download. Try again.')
    await check()
    return parts.join('')
  }

  return { create, unlock, read, csv,
    async list(ctx: RequestContext, viewId: string) {
      const { view, guards } = await owner(ctx, viewId)
      return credentials.list(ctx, view, publication(view, descriptors.get(view.appId, view.entityId).schema), guards)
    },
    async revoke(ctx: RequestContext, viewId: string, id: string) {
      const { view, guards } = await owner(ctx, viewId)
      return credentials.revoke(ctx, view, id, guards)
    },
  }
}
