import { createUlid } from '../../../core/shared/ids'
import { canonical, canonicalHash } from '../../admission/canonical'
import { AdmissionError } from '../../admission/errors'
import type { AdmissionPort } from '../../admission/ports'
import { trustedPredicate } from '../../admission/sql.server'
import type { RequestContext } from '../../authority/ports'
import { schemaGuard } from '../change.server'
import type { Field, Filter, RecordRow } from '../contracts'
import { assertGuards } from '../fence.server'
import { baseAccess } from '../manual/base-access.server'
import { manualAuthority } from '../manual/authority.server'
import type { createRecordServices } from '../service.server'
import {
  publishInterface, type InterfaceDetailData, type InterfaceGridData, type InterfaceOptions,
  type InterfacePageData, type InterfaceSummary,
} from './definition'
import { interfaceRepository, versionsTable } from './repository.server'

function unavailable() {
  return new AdmissionError('not_found', 'Interface page not found.')
}

function projectRecord(row: RecordRow, fields: Field[]) {
  return { id: row.id, fields: Object.fromEntries(fields.flatMap(({ id }) => row.fields[id] ? [[id, row.fields[id]]] : [])) }
}

export function createInterfaces(db: D1Database, services: ReturnType<typeof createRecordServices>, admission: AdmissionPort) {
  const repository = interfaceRepository(db), { metadata, policy, descriptors } = services

  async function member(ctx: RequestContext, appId: string) {
    const access = await baseAccess(db, ctx, appId)
    if (!access) throw unavailable()
    return access
  }

  async function designer(ctx: RequestContext, appId: string) {
    const access = await member(ctx, appId)
    if (!access.canAdopt) throw new AdmissionError('forbidden', 'Only a base owner or creator can design interface pages.')
    return access
  }

  async function viewPage(ctx: RequestContext, appId: string, pageId: string, version?: number) {
    const access = await member(ctx, appId)
    const page = await repository.read(appId, pageId, access.canAdopt ? version : undefined)
    if (!access.canAdopt && (!page.audience.includes(ctx.principal.id) || (version !== undefined && version !== page.version))) throw unavailable()
    const guards = [...access.guards, repository.readGuard(page)]
    if (version === undefined || !access.canAdopt) guards.push(repository.versionGuard(appId, pageId, page.version))
    return { page, guards, canDesign: access.canAdopt }
  }

  async function savedGrid(ctx: RequestContext, appId: string, viewId: string) {
    const shared = await db.prepare("SELECT 1 FROM record_views WHERE id = ? AND app_id = ? AND visibility = 'app' AND deleted_at IS NULL")
      .bind(viewId, appId).first()
    if (!shared) throw new AdmissionError('not_found', 'Choose a shared saved grid from this base.')
    const view = await metadata.readView(ctx, viewId)
    if (view.appId !== appId || view.visibility !== 'app' || view.display !== 'grid') {
      throw new AdmissionError('not_found', 'Choose a shared saved grid from this base.')
    }
    const guard = trustedPredicate(`EXISTS (SELECT 1 FROM record_views
      WHERE id = ? AND app_id = ? AND version = ? AND visibility = 'app' AND deleted_at IS NULL)`, [view.id, appId, view.version])
    const descriptor = descriptors.get(appId, view.entityId)
    return { view, descriptor, guards: [guard, schemaGuard(descriptor)] }
  }

  function personFields(fields: Field[], readable: readonly string[]) {
    return fields.filter(field => field.type === 'person' && readable.includes(field.id))
  }

  return {
    async list(ctx: RequestContext, appId: string) {
      const access = await member(ctx, appId)
      const items = await repository.list(appId, access.canAdopt, ctx.principal.id)
      await assertGuards(db, access.guards)
      return { items, canDesign: access.canAdopt }
    },
    async options(ctx: RequestContext, appId: string): Promise<InterfaceOptions> {
      const access = await designer(ctx, appId)
      const [views, members] = await Promise.all([metadata.views(ctx, appId), repository.members(appId)])
      const shared = views.filter(view => view.display === 'grid' && view.visibility === 'app')
      const scopes = new Map(await Promise.all([...new Set(shared.map(view => view.entityId))].map(async entityId =>
        [entityId, await policy.scope(ctx, { appId, entityId, purpose: 'read' })] as const)))
      const grids = shared.map(view => {
        const { label, fields } = descriptors.get(appId, view.entityId).schema
        return {
          id: view.id, name: view.name, table: label,
          personFields: personFields(fields, scopes.get(view.entityId)!.readableFieldIds).map(({ id, label }) => ({ id, label })),
        }
      })
      await assertGuards(db, [...access.guards, ...[...scopes.values()].flatMap(scope => scope.currentAuthorityGuards)])
      return { grids, members }
    },
    async read(ctx: RequestContext, appId: string, pageId: string, version?: number): Promise<InterfacePageData> {
      const { page, guards, canDesign } = await viewPage(ctx, appId, pageId, version)
      if (version !== undefined && !canDesign) throw new AdmissionError('forbidden', 'Only a base owner or creator can open version history.')
      await assertGuards(db, guards)
      const { title, tabs } = page.layout
      return {
        id: pageId, title, version: page.version,
        tabs: tabs.map(tab => ({
          id: tab.id, title: tab.title,
          sections: tab.sections.map(({ id, title, showDetails }) => ({ id, title, showDetails })),
        })),
        ...(canDesign ? { editor: {
          layout: page.layout, audience: page.audience, authorName: page.authorName, publishedAt: page.publishedAt,
        } } : {}),
      }
    },
    async history(ctx: RequestContext, appId: string, pageId: string) {
      const access = await designer(ctx, appId)
      const items = await repository.history(appId, pageId)
      await assertGuards(db, access.guards)
      if (!items.length) throw unavailable()
      return { items }
    },
    async publish(ctx: RequestContext, appId: string, pageId: string, body: unknown) {
      const input = publishInterface.parse(body)
      await designer(ctx, appId)
      const inputHash = await canonicalHash({ appId, pageId, ...input })
      const action = input.kind === 'restore' ? 'interface.restore' : 'interface.publish'
      const permit = await manualAuthority(db, policy, ctx, appId, inputHash)
      const replay = await admission.replay<InterfaceSummary>(ctx, input.commandId, action, appId, inputHash)
      if (replay) return replay.result

      const current = repository.versionGuard(appId, pageId, input.expectedVersion)
      await assertGuards(db, [current])
      if (input.kind === 'restore' && input.version >= input.expectedVersion) {
        throw new AdmissionError('validation', 'Choose an earlier published version to restore.')
      }
      const definition = input.kind === 'publish' ? input : await repository.read(appId, pageId, input.version)
      const { layout, audience } = definition
      const audienceGuard = repository.audienceGuard(appId, audience)
      if (!audience.length || !await db.prepare(`SELECT 1 WHERE ${audienceGuard.sql}`).bind(...audienceGuard.values).first()) {
        throw new AdmissionError('validation', 'This version needs an audience of current base members. Edit the page and select its audience before publishing.')
      }
      const guards = [current, audienceGuard]
      if ('rowId' in definition) guards.push(repository.readGuard(definition))
      const sections = layout.tabs.flatMap(tab => tab.sections)
      const viewIds = new Set(sections.map(section => section.viewId))
      for (const viewId of viewIds) {
        const { view, descriptor, guards: gridGuards } = await savedGrid(ctx, appId, viewId)
        guards.push(...gridGuards)
        const fieldIds = sections.filter(section => section.viewId === viewId).flatMap(section => section.viewerFieldId ?? [])
        if (!fieldIds.length) continue
        const scope = await policy.scope(ctx, { appId, entityId: view.entityId, purpose: 'read' })
        const available = personFields(descriptor.schema.fields, scope.readableFieldIds)
        if (fieldIds.some(id => !available.some(field => field.id === id))) {
          throw new AdmissionError('validation', 'Choose a person field from the saved grid’s table.')
        }
        guards.push(...scope.currentAuthorityGuards)
      }
      const version = input.expectedVersion + 1
      const result = await admission.commit<InterfaceSummary>(ctx, {
        commandId: input.commandId, action, appId, canonicalInputHash: inputHash,
        permit: { ...permit, action }, guards,
        mutations: [{ kind: 'insert', table: versionsTable, row: {
          id: createUlid(), app_id: appId, page_id: pageId, version, actor_id: ctx.principal.id,
          definition_json: canonical(layout), audience_json: canonical(audience),
          created_at: ctx.now, updated_at: ctx.now,
        } }],
        audit: [{ action, subject: null, changes: [], sourceIds: [], personalContentRefs: [] }],
        events: [], outbox: [], committedResult: { id: pageId, title: layout.title, version },
      })
      return result.result
    },
    async section(ctx: RequestContext, appId: string, pageId: string, version: number, sectionId: string,
      input: { cursor?: string; recordId?: string }): Promise<InterfaceGridData | InterfaceDetailData> {
      const { page, guards } = await viewPage(ctx, appId, pageId, version)
      const section = page.layout.tabs.flatMap(tab => tab.sections).find(item => item.id === sectionId)
      if (!section || (input.recordId && !section.showDetails)) throw unavailable()
      const { view, descriptor, guards: gridGuards } = await savedGrid(ctx, appId, section.viewId)
      const scope = await policy.scope(ctx, { appId, entityId: view.entityId, purpose: 'read' })
      let filter: Filter | undefined
      if (section.viewerFieldId) {
        const available = personFields(descriptor.schema.fields, scope.readableFieldIds)
        if (!available.some(field => field.id === section.viewerFieldId)) {
          throw new AdmissionError('not_found', 'This grid’s assignment field is unavailable.')
        }
        filter = { kind: 'condition', fieldId: section.viewerFieldId, op: 'eq', value: ctx.principal.id }
      }
      const query = input.recordId
        ? { limit: 1, fields: descriptor.schema.fields.filter(field => scope.readableFieldIds.includes(field.id)).map(field => field.id), sort: [], groupBy: [] }
        : { limit: 25, cursor: input.cursor }
      const { schema, records } = await metadata.viewQuery(ctx, view, { ...query, includeGroups: false, filter }, input.recordId)
      let data: InterfaceGridData | InterfaceDetailData
      if (input.recordId) {
        const [row] = records.items
        if (!row) throw new AdmissionError('not_found', 'Record not found in this grid.')
        data = { fields: schema.fields, row: projectRecord(row, schema.fields) }
      } else {
        const fields = view.fields.flatMap(id => schema.fields.find(field => field.id === id) ?? [])
        data = { fields, rows: records.items.map(row => projectRecord(row, fields)), nextCursor: records.nextCursor }
      }
      await assertGuards(db, [...guards, ...gridGuards, ...scope.currentAuthorityGuards])
      return data
    },
  }
}
