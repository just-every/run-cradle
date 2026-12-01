import { AdmissionError } from '../../admission/errors'
import { parseFormula } from '../formula-parser'
import { expressionType } from '../calculation-schema'
import { createDescriptorRegistry } from '../descriptors.server'
import { compileSchemaSet } from '../migration.server'
import { validateLinkPickers } from '../link-picker-schema'
import type { EntitySchema } from '../contracts'
import type { SchemaDraft } from './contracts'

const FIELD_TYPES = ['email','rating','duration','barcode','phone','text','url','number','date','instant','money','select','multi_select','person','boolean','relation','attachment','computed']

/** Parse formula text into its computed field, then resolve result types once every candidate AST is present. Mutates the draft. */
export function resolveFormulaSources(draft: SchemaDraft) {
  for (const [fieldId, source] of Object.entries(draft.formulaSources ?? {})) {
    const table = draft.tables.find(t => t.fields.some(f => f.id === fieldId)), field = table?.fields.find(f => f.id === fieldId)
    if (!table || field?.type !== 'computed') throw new AdmissionError('validation', 'Formula text must identify a computed field.')
    try { field.expression = parseFormula(source, table.fields); field.readOnly = true } catch (error) { throw new AdmissionError('validation', `${field.label}: ${(error as Error).message}`) }
  }
  for (const table of draft.tables) for (const field of table.fields) if (draft.formulaSources?.[field.id] !== undefined) {
    try { const type = expressionType(field.expression!, table, draft.tables); field.resultType = type === 'blank' ? 'text' : type } catch (error) { throw new AdmissionError('validation', `${field.label}: ${(error as Error).message}`) }
  }
}

/** The table and field rules a manual base must meet, checked without the database. */
export function assertDraftSchemas(appId: string, schemas: EntitySchema[]) {
  if (new Set(schemas.map(t => t.id)).size !== schemas.length) throw new AdmissionError('validation', 'Table identities must be unique.')
  const ids = new Set([appId, ...schemas.flatMap(schema => [
    schema.id, ...schema.fields.flatMap(field => [field.id, ...(field.options ?? []).map(option => option.id)]),
    ...(schema.incomingRelations ?? []).map(relation => relation.id), ...(schema.validationRules ?? []).map(rule => rule.id),
  ])])
  for (const schema of schemas) {
    for (const button of schema.recordButtons ?? []) {
      if (ids.has(button.id)) throw new AdmissionError('validation', `${button.label}: button identity must be unique within the base.`)
      ids.add(button.id)
    }
    for (const incoming of schema.incomingRelations ?? []) { const relation = schemas.find(s => s.id === incoming.sourceEntityId)?.fields.find(f => f.id === incoming.sourceFieldId)?.relation; if (!relation || relation.ownerAppId !== schema.appId || relation.entityId !== schema.id) throw new AdmissionError('validation', 'Incoming relation must reference a canonical link targeting this table.') }
    if (schema.fields.some(f => f.label === '_record_id')) throw new AdmissionError('validation', 'The field name _record_id is reserved for recovery imports.')
    if (new Set(schema.fields.map(f => f.label)).size !== schema.fields.length) throw new AdmissionError('validation', 'Field names must be unique within a table for unambiguous CSV mapping.')
    for (const field of schema.fields) {
      if (!FIELD_TYPES.includes(field.type)) throw new AdmissionError('validation', `${field.label}: this builder does not support this type.`)
      if (field.readOnly && field.type !== 'computed') throw new AdmissionError('validation', 'Read-only is reserved for lookup fields.')
      if (field.relation && (field.relation.ownerAppId !== appId || field.relation.onDelete !== 'restrict')) throw new AdmissionError('validation', 'Links must target records in this base and restrict deletion.')
      if (field.type === 'computed' && (!field.expression || !field.resultType)) throw new AdmissionError('validation', `${field.label}: a calculation needs an expression and result type.`)
      if (field.type !== 'relation' && field.relation || field.type !== 'computed' && field.expression) throw new AdmissionError('validation', 'Only links declare relations and only lookups declare expressions.')
      if (['select','multi_select'].includes(field.type) && (!field.options?.length || new Set(field.options.map(o => o.id)).size !== field.options.length || new Set(field.options.map(o => o.label)).size !== field.options.length)) throw new AdmissionError('validation', 'Select options must be unique and nonempty.')
    }
  }
}

/** Everything buildPreview checks of a new base without the database: a deploy's health check runs it on each
 * starting template, so a template adoption would refuse stops the deploy instead of the owner's first session. */
export async function checkNewBaseDraft(input: SchemaDraft) {
  const draft = structuredClone(input), at = new Date(0).toISOString()
  resolveFormulaSources(draft)
  const schemas: EntitySchema[] = draft.tables.map(t => ({ ...t, appId: draft.appId, version: 1, createdAt: at, updatedAt: at, physicalRevision: 'manual_check', lifecycle: { states: ['active'], initial: 'active', transitions: [] } }))
  assertDraftSchemas(draft.appId, schemas)
  await compileSchemaSet(schemas, createDescriptorRegistry([]), {}, {})
  validateLinkPickers(schemas, [])
}
