import type { Page } from '../../../contracts/primitives'
import type { EntitySchema, Field, Query, RecordRow } from '../../../domains/records/contracts'
import { readApi } from '../../shared/api'
import { primaryRecordField, recordLabel } from '../record-label'
import { createSummaryAccumulator } from '../../../domains/records/view-summary-accumulator'
import { VIEW_SUMMARY_LIMIT } from '../view-summary-query'
import { summaryEmpty, type SummaryValue } from '../../../domains/records/view-summary-values'
import { fieldType, type DashboardConfiguration } from './configuration'

export type DrillRecord = { id: string; label: string }
export type Result = { value: SummaryValue; records: DrillRecord[]; noValues: boolean }
export type Group = { key: string; label: string; position?: number }
type ChartGroup = { group: Group; result: Result }
type PivotRow = { group: Group; cells: Map<string, Result> }
export type DashboardSnapshot = {
  total: Result
  matches: number
  chart: ChartGroup[] | null
  pivot: { rows: PivotRow[]; columns: Group[] } | null
}

function bucket(field?: Field) {
  const records: DrillRecord[] = []
  const accumulator = field && createSummaryAccumulator(field)
  let hasUnavailableCell = false
  return {
    add(row: RecordRow, record: DrillRecord) {
      accumulator?.add(row)
      if (!field) {
        records.push(record)
        return
      }
      const cell = row.fields[field.id]
      if (cell?.state !== 'value') hasUnavailableCell = true
      else if (!summaryEmpty(cell.value)) records.push(record)
    },
    result: (): Result => ({
      records,
      noValues: !hasUnavailableCell && records.length === 0,
      value: accumulator?.result('sum') ?? { available: true, value: String(records.length) },
    }),
  }
}

function groupOf(row: RecordRow, field?: Field): Group | null {
  if (!field) return { key: 'all', label: 'All records' }
  const cell = row.fields[field.id]
  if (cell?.state !== 'value') return null
  const { value } = cell
  if (value === null) return { key: 'null', label: '(Empty)' }
  if (typeof value === 'boolean') return { key: String(value), label: value ? 'Yes' : 'No' }
  if (typeof value !== 'string') return null
  const type = fieldType(field)
  const position = type === 'date' || type === 'instant' ? Date.parse(value) : ['number', 'rating', 'duration'].some(item => item === type) ? Number(value) : undefined
  const label = type === 'select' ? field.options?.find(option => option.id === value)?.label ?? value : value || '(Blank text)'
  return { key: JSON.stringify(value), label, position }
}

function groupOrder(a: Group, b: Group) {
  if (a.position !== undefined && b.position !== undefined) return a.position - b.position
  if (a.position !== undefined || b.position !== undefined) return a.position === undefined ? 1 : -1
  return a.label.localeCompare(b.label, undefined, { numeric: true })
}

export async function readDashboard(schema: EntitySchema, config: DashboardConfiguration, signal: AbortSignal): Promise<DashboardSnapshot> {
  const find = (id: string) => schema.fields.find(field => field.id === id)
  const measure = find(config.measure), chartField = find(config.chartGroup), rowField = find(config.pivotRows), columnField = find(config.pivotColumns)
  const fields = [...new Set([primaryRecordField(schema), measure, chartField, rowField, columnField].flatMap(field => field ? [field.id] : []))]
  const filter = config.filter.kind === 'all' && !config.filter.conditions.length ? undefined : config.filter
  const url = `/api/v1/apps/${schema.appId}/entities/${schema.id}/query`
  const total = bucket(measure)
  const chart = new Map<string, { group: Group; bucket: ReturnType<typeof bucket> }>()
  const pivot = new Map<string, { group: Group; cells: Map<string, ReturnType<typeof bucket>> }>()
  const columns = new Map<string, Group>()
  const ids = new Set<string>()
  let chartReadable = true, pivotReadable = true
  let cursor: string | undefined, expected: Page<RecordRow>['total'] | undefined
  do {
    signal.throwIfAborted()
    const query: Query = { fields, cursor, filter, limit: 200 }
    const { data } = await readApi<Page<RecordRow>>(url, { method: 'POST', body: JSON.stringify(query) }, signal)
    signal.throwIfAborted()
    if (expected && (expected.kind !== data.total.kind || expected.value !== data.total.value)) throw Error('The matching records changed. Apply the dashboard again.')
    expected = data.total
    if (ids.size + data.items.length > VIEW_SUMMARY_LIMIT) throw Error(`The dashboard supports up to ${VIEW_SUMMARY_LIMIT.toLocaleString()} matching records. Narrow the filters to calculate results.`)
    for (const row of data.items) {
      if (ids.has(row.id)) throw Error('The query repeated a record. Apply the dashboard again.')
      ids.add(row.id)
      const record = { id: row.id, label: recordLabel(row, schema) }
      total.add(row, record)

      const chartGroup = groupOf(row, chartField)
      if (!chartGroup) chartReadable = false
      if (chartReadable && chartGroup) {
        let item = chart.get(chartGroup.key)
        if (!item) chart.set(chartGroup.key, item = { group: chartGroup, bucket: bucket(measure) })
        item.bucket.add(row, record)
      }

      const pivotRow = groupOf(row, rowField), column = groupOf(row, columnField)
      if (!pivotRow || !column) pivotReadable = false
      if (pivotReadable && pivotRow && column) {
        columns.set(column.key, column)
        let item = pivot.get(pivotRow.key)
        if (!item) pivot.set(pivotRow.key, item = { group: pivotRow, cells: new Map() })
        let cell = item.cells.get(column.key)
        if (!cell) item.cells.set(column.key, cell = bucket(measure))
        cell.add(row, record)
      }
    }
    if (data.nextCursor && (!data.items.length || data.nextCursor === cursor)) throw Error('The query could not finish. Apply the dashboard again.')
    cursor = data.nextCursor ?? undefined
  } while (cursor)
  if (expected.kind === 'exact' ? ids.size !== expected.value : ids.size < expected.value) throw Error('The query ended before every matching record was read. Apply the dashboard again.')
  return {
    total: total.result(),
    matches: ids.size,
    chart: chartReadable ? [...chart.values()].sort((a, b) => groupOrder(a.group, b.group)).map(item => ({ group: item.group, result: item.bucket.result() })) : null,
    pivot: pivotReadable ? {
      rows: [...pivot.values()].sort((a, b) => groupOrder(a.group, b.group)).map(item => ({ group: item.group, cells: new Map([...item.cells].map(([key, value]) => [key, value.result()])) })),
      columns: [...columns.values()].sort(groupOrder),
    } : null,
  }
}
