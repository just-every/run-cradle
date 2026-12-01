import { trustedPredicate } from '../admission/sql.server'
import type { DescriptorRegistry, EntityDescriptor } from '../records/descriptors.server'
import { assertGuards } from '../records/fence.server'
import type { AccessPreviewDraft, AccessPreviewOptions, AccessPreviewRules } from './access-preview'
import { readAccessDiff } from './access-preview-diff.server'
import { previewOwner, previewPeople, previewTarget } from './access-preview-target.server'
import type { AuthorityFilter, Policy } from './contracts'
import { AuthorityError, denied } from './errors'
import type { PolicyPort, RequestContext } from './ports'
import { compileFilter, type EntityRegistry } from './scope.server'

type TableRequest = { appId: string; entityId: string; target: string }

function hasReadRule(rule: Policy['rules'][number], entityId: string) {
  return rule.entityId === entityId && (rule.purposes ?? ['read']).includes('read')
}

export function createAccessPreview(db: D1Database, policy: PolicyPort, descriptors: DescriptorRegistry, entities: EntityRegistry) {
  async function fullRead(ctx: RequestContext, { schema }: EntityDescriptor) {
    const scope = await policy.scope(ctx, { appId: schema.appId, entityId: schema.id, purpose: 'read' })
    if (!scope.unrestrictedRows || schema.fields.some(field => !scope.readableFieldIds.includes(field.id)))
      return denied('Previewing access requires current read access to all rows and fields in this table.')
    return scope.currentAuthorityGuards
  }

  async function options(ctx: RequestContext, appId: string): Promise<AccessPreviewOptions> {
    const owner = await previewOwner(db, ctx, appId)
    const tables: AccessPreviewOptions['tables'] = []
    for (const descriptor of descriptors.list(appId)) {
      try {
        await fullRead(ctx, descriptor)
        tables.push({ id: descriptor.schema.id, label: descriptor.schema.label })
      } catch (error) {
        if (!(error instanceof AuthorityError) || error.code !== 'forbidden') throw error
      }
    }
    return { tables, people: await previewPeople(db, appId, owner), roles: owner.roles }
  }

  async function table(ctx: RequestContext, { appId, entityId, target }: TableRequest) {
    const owner = await previewOwner(db, ctx, appId)
    const descriptor = descriptors.list(appId).find(value => value.schema.id === entityId)
    const entity = entities.get(appId, entityId)
    if (!descriptor || !entity) throw new AuthorityError('not_found', 'Base table not found.', 404)
    const readGuards = await fullRead(ctx, descriptor)
    const subject = await previewTarget(db, ctx, descriptor.schema, target, owner)
    const schema = descriptor.schema
    const schemaGuard = trustedPredicate(`EXISTS(SELECT 1 FROM record_schemas s
      WHERE s.app_id=? AND s.id=? AND s.version=? AND s.physical_revision=?
        AND NOT EXISTS(SELECT 1 FROM record_trash t WHERE t.app_id=s.app_id AND t.entity_id=s.id AND t.kind='table'))`,
      [appId, entityId, schema.version, schema.physicalRevision])
    return { descriptor, entity, subject, guards: [...subject.guards, ...readGuards, schemaGuard] }
  }

  async function rules(ctx: RequestContext, input: TableRequest): Promise<AccessPreviewRules> {
    const { descriptor, entity, subject, guards } = await table(ctx, input)
    await assertGuards(db, guards)
    return {
      revision: subject.revision,
      fields: descriptor.schema.fields.map(field => {
        const type = entity.fields.find(item => item.id === field.id)?.type
        const filterType = type === 'text' || type === 'boolean' || type === 'date' || type === 'select' || type === 'number' ? type : undefined
        return { id: field.id, label: field.label, filterType, options: field.options?.map(({ id, label }) => ({ id, label })) }
      }),
      rules: subject.rules.filter(rule => hasReadRule(rule, input.entityId)).map(rule => ({
        id: rule.id,
        effect: rule.effect,
        rowScope: rule.rows.kind === 'condition' || rule.rows.conditions.length ? 'filtered' : rule.rows.kind === 'all' ? 'all' : 'none',
        readableFieldIds: rule.readableFields.filter(id => descriptor.fields.has(id)),
      })),
    }
  }

  async function preview(ctx: RequestContext, input: TableRequest & { revision: string; draft: AccessPreviewDraft; cursor?: string }) {
    const { descriptor, entity, subject, guards } = await table(ctx, input)
    if (subject.revision !== input.revision)
      throw new AuthorityError('version_conflict', 'The base or member policy changed. Reload the current rule and try again.', 409)
    const { ruleId, effect, readableFieldIds } = input.draft
    const existing = subject.rules.find(rule => rule.id === ruleId && hasReadRule(rule, input.entityId))
    if ((ruleId && !existing) || readableFieldIds.some(id => !descriptor.fields.has(id)))
      throw new AuthorityError('validation', 'The draft refers to a rule or field outside this table.', 400)

    let rows: AuthorityFilter = input.draft.rows ?? existing?.rows ?? { kind: 'all', conditions: [] }
    if (input.draft.rows && rows.kind === 'condition') {
      const field = descriptor.fields.get(rows.fieldId)
      if (field?.field.type === 'select') {
        const choice = rows.value
        const option = field.field.options?.find(option => option.id === choice)
        if (!option) throw new AuthorityError('validation', 'Choose a current option for the row filter.', 400)
        rows = { ...rows, value: field.selectValues?.[option.id] ?? option.id }
      }
    }
    if (input.draft.rows) compileFilter(rows, entity, ctx.now)
    const draft: Policy['rules'][number] = {
      id: existing?.id ?? input.entityId, entityId: input.entityId, principals: [{ id: subject.principalId, kind: 'human' }],
      effect, rows, readableFields: readableFieldIds, writableFields: [], actions: [], purposes: ['read'],
    }
    const evaluated = [...subject.rules.filter(rule => rule !== existing), draft]
    await assertGuards(db, guards)
    const result = await readAccessDiff(db, ctx, descriptor, entity, subject.rules, evaluated, guards, input.cursor)
    await assertGuards(db, guards)
    return result
  }

  return { options, rules, preview }
}
