import { z } from 'zod'
import type { EntitySchema, Field, Filter } from '../../../domains/records/contracts'
import { filterSchema } from '../../../domains/records/validators'
import { summaryNumeric } from '../../../domains/records/view-summary-values'

export const chartTypes = ['Bar', 'Line', 'Area', 'Pie', 'Scatter'] as const
const configurationSchema = z.object({
  chart: z.enum(chartTypes),
  measure: z.string(),
  chartGroup: z.string(),
  pivotRows: z.string(),
  pivotColumns: z.string(),
  filter: filterSchema,
}).strict()

export type DashboardConfiguration = z.infer<typeof configurationSchema>

export const fieldType = (field: Field) => field.type === 'computed' ? field.resultType : field.type
export function groupingFields(schema: EntitySchema) {
  return schema.fields.filter(field => ['text', 'select', 'boolean', 'number', 'date', 'instant', 'email', 'phone', 'url', 'rating', 'duration'].some(type => type === fieldType(field)))
}

export function scatterField(field: Field) {
  return ['number', 'date', 'instant', 'rating', 'duration'].some(type => type === fieldType(field))
}

export const emptyFilter: Filter = { kind: 'all', conditions: [] }

export function defaultConfiguration(schema: EntitySchema): DashboardConfiguration {
  const fields = groupingFields(schema)
  const group = fields.find(field => fieldType(field) === 'select')
  const columns = fields.find(field => field.id !== group?.id && ['select', 'boolean'].includes(fieldType(field) ?? ''))
  return { chart: 'Bar', measure: '', chartGroup: '', pivotRows: group?.id ?? '', pivotColumns: columns?.id ?? '', filter: emptyFilter }
}

export function restoreConfiguration(key: string, schema: EntitySchema): DashboardConfiguration | null {
  try {
    const stored = localStorage.getItem(key)
    if (!stored) return null
    const parsed = configurationSchema.safeParse(JSON.parse(stored))
    if (!parsed.success) return null
    const saved = parsed.data
    const fields = groupingFields(schema)
    const hasGroup = (id: string) => !id || fields.some(field => field.id === id)
    const hasFilterFields = (filter: Filter): boolean => filter.kind === 'condition'
      ? schema.fields.some(field => field.id === filter.fieldId)
      : filter.conditions.every(hasFilterFields)
    if (saved.measure && !schema.fields.some(field => field.id === saved.measure && summaryNumeric(field))) return null
    if (!hasGroup(saved.chartGroup) || !hasGroup(saved.pivotRows) || !hasGroup(saved.pivotColumns) || !hasFilterFields(saved.filter)) return null
    if (saved.chart === 'Scatter' && !fields.some(field => field.id === saved.chartGroup && scatterField(field))) return null
    return saved
  } catch {
    return null
  }
}
