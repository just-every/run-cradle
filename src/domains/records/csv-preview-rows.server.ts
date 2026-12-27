import type { CellValue } from '../../contracts/primitives'
import type { PolicyScope, RequestContext } from '../authority/ports'
import type { SqlPredicate } from '../admission/ports'
import { AdmissionError } from '../admission/errors'
import { canonical } from '../admission/canonical'
import { createUlid } from '../../core/shared/ids'
import type { Field, RecordRow } from './contracts'
import type { EntityDescriptor } from './descriptors.server'
import type { createRecordServices } from './service.server'
import type { CsvPreviewRequest } from './csv.server'
import { csvMatchFields } from './csv-mapping-contracts'
import type { parseCsv } from '../portability/csv'
import type { CsvImportRejection, CsvImportRow } from './csv-import-contracts'
import { createCsvLabels, decodeDisplayCsvValue, displayCsvValue } from './csv-display.server'
import { decodeCsvValue } from './csv-values'
import { idSchema } from './validators'
import { validateCsvCell } from './csv-validation'

type MatchColumn = { field: Field; index: number }

function group<T>(groups: Map<string, T[]>, key: string, item: T) {
  const members = groups.get(key)
  if (members) members.push(item)
  else groups.set(key, [item])
}

// Index complete typed tuples, never concatenated display strings. Count every
// source occurrence before validating the rest of the row, even on a bad row.
function indexMatches(csv: ReturnType<typeof parseCsv>, columns: MatchColumn[], byId: boolean, existing: RecordRow[]) {
  const records = new Map<string, RecordRow[]>(), occurrences = new Map<string, number[]>()
  const idColumn = csv.headers.indexOf('_record_id')
  if (byId || columns.length) for (const record of existing) {
    const values = columns.map(({ field }) => {
      const cell = record.fields[field.id]
      return cell?.state === 'value' ? cell.value : null
    })
    if (!values.includes(null)) group(records, byId ? record.id : canonical(values), record)
  }
  const keys = csv.rows.map((cells, index) => {
    const problems: string[] = [], decoded: Record<string, CellValue> = {}
    if (byId && !idSchema.safeParse(cells[idColumn]).success)
      problems.push('The matching value must be nonempty and unique within the CSV.')
    for (const { field, index: column } of columns) {
      const raw = cells[column]!
      if (!raw.trim()) {
        problems.push(`${field.label}: Fill in this matching value before importing.`)
        continue
      }
      try { decoded[field.id] = decodeDisplayCsvValue(field, raw) }
      catch (error) {
        if (!(error instanceof AdmissionError) || error.code !== 'validation') throw error
        problems.push(error.message)
      }
    }
    const error = problems.length ? problems : undefined
    let key: string | undefined
    if (!error && byId) key = cells[idColumn]
    if (!error && columns.length) key = canonical(columns.map(({ field }) => decoded[field.id]))
    if (key !== undefined) group(occurrences, key, index + 2)
    return { key, error, decoded }
  })
  return { keys, records, occurrences }
}

export async function previewCsvRows(
  ctx: RequestContext, request: CsvPreviewRequest, csv: ReturnType<typeof parseCsv>,
  descriptor: EntityDescriptor, scope: PolicyScope, existing: RecordRow[],
  writer: ReturnType<typeof createRecordServices>['writer'], labels: ReturnType<typeof createCsvLabels>,
) {
  const matchIds = csvMatchFields(request), byId = matchIds[0] === '_record_id'
  const mapped = request.mapping.map(mapping => {
    const field = descriptor.fields.get(mapping.fieldId)?.field
    if (!field || !scope.readableFieldIds.includes(field.id) || !scope.writableFieldIds.includes(field.id))
      throw new AdmissionError('forbidden', 'Mapped field is unavailable.')
    return { field, index: csv.headers.indexOf(mapping.column) }
  })
  const merge = byId ? [] : matchIds.map(id => mapped.find(mapping => mapping.field.id === id)!)
  const mappedIndexes = new Set(mapped.map(({ index }) => index))
  if (byId) mappedIndexes.add(csv.headers.indexOf('_record_id'))
  const warnings = csv.headers.flatMap((header, index) => {
    if (mappedIndexes.has(index)) return []
    const filled = csv.rows.filter(cells => cells[index] !== '').length
    return filled ? [`${header}: ${filled} nonempty ${filled === 1 ? 'value' : 'values'} will be skipped because this column is unmapped.`] : []
  })
  if (!byId) for (const { field, index } of mapped) {
    if (field.required || matchIds.includes(field.id) || !csv.rows.some(cells => cells[index] === '')) continue
    if (field.type === 'text') warnings.push(`${field.label}: blank cells import as empty text. This format cannot distinguish empty text from null.`)
    if (field.type === 'multi_select') warnings.push(`${field.label}: blank cells import as empty selections. This format cannot distinguish an empty selection from null.`)
  }
  const primary = descriptor.schema.primaryFieldId
    ? descriptor.fields.get(descriptor.schema.primaryFieldId)?.field
    : descriptor.schema.fields.find(field => field.type === 'text')
  const primaryColumn = mapped.find(mapping => mapping.field.id === primary?.id)
  const rows: CsvImportRow[] = [], errors: CsvImportRejection[] = [], guards: SqlPredicate[] = []
  const { keys, records, occurrences } = indexMatches(csv, merge, byId, existing)

  for (const [index, cells] of csv.rows.entries()) {
    const row = index + 2, key = keys[index]!
    let label = primaryColumn ? cells[primaryColumn.index]!.trim() : ''
    try {
      const problems = key.error ?? []
      const duplicates = key.key === undefined ? [] : occurrences.get(key.key)!
      if (duplicates.length > 1) {
        const other = duplicates[0] === row ? duplicates[1] : duplicates[0]
        problems.push(`Duplicate match in the file (${duplicates.length} rows). Check row ${other} and correct the file or add another matching field.`)
      }
      const matches = key.key === undefined ? [] : records.get(key.key) ?? []
      if (byId && !key.error && matches.length !== 1) throw new AdmissionError('forbidden', 'An original record is unavailable. Recovery updates only currently accessible existing records.')
      if (matches.length > 1)
        problems.push(`${matches.length} records match in the table. Correct the table or add another matching field.`)
      const prior = matches.length === 1 ? matches[0] : undefined
      if (!primaryColumn && primary && prior) {
        const cell = prior.fields[primary.id]
        if (cell?.state === 'value' && cell.value !== null) label = displayCsvValue(primary, cell.value)
      }
      if (merge.length > 1) {
        const combination = merge.map(({ field, index }) => `${field.label} ${JSON.stringify(cells[index])}`).join(' · ')
        label = label && primary && !matchIds.includes(primary.id) ? `${label} · ${combination}` : combination
      } else if (!label && merge.length) label = cells[merge[0]!.index]!.trim()
      if (!label) label = `CSV row ${row}`
      const values: Record<string, CellValue> = {}
      for (const { field, index: column } of mapped) {
        if (matchIds.includes(field.id)) {
          if (!key.error) values[field.id] = key.decoded[field.id]!
          continue
        }
        const raw = cells[column]!
        try {
          values[field.id] = byId ? decodeCsvValue(field, raw)
            : field.type === 'relation' ? await labels.resolve(field, raw) : decodeDisplayCsvValue(field, raw)
        } catch (error) {
          if (!(error instanceof AdmissionError) || error.code !== 'validation') throw error
          problems.push(error.message)
        }
      }
      if (!matches.length) for (const field of descriptor.schema.fields)
        if (field.required && field.defaultValue === undefined && field.type !== 'computed' && !mapped.some(mapping => mapping.field.id === field.id)) {
          try { validateCsvCell(field, null) } catch (error) {
            if (!(error instanceof AdmissionError) || error.code !== 'validation') throw error
            problems.push(error.message)
          }
        }
      if (problems.length) {
        const uniqueProblems = [...new Set(problems)]
        errors.push({ row, label, message: uniqueProblems.join(' '), problems: uniqueProblems })
        continue
      }
      const changed = Object.fromEntries(Object.entries(values).filter(([id, value]) => {
        const cell = prior?.fields[id]
        return !prior || cell?.state !== 'value' || canonical(cell.value) !== canonical(value)
      }))
      const record: CsvImportRow = { row, label, id: prior?.id ?? createUlid(), version: prior?.version ?? null,
        before: Object.fromEntries(Object.keys(changed).flatMap(id=>{const cell=prior?.fields[id];return cell?.state==='value'?[[id,cell.value]]:[]})), values: changed, operation: prior ? Object.keys(changed).length ? 'update' : 'unchanged' : 'create' }
      const change = record.version === null ? await writer.prepareCreate(ctx, scope, changed, record.id, { pending: [], notifyAssignments: false })
        : await writer.prepareChange(ctx, scope, { ref: { appId: request.appId, entityId: request.entityId, recordId: record.id }, expectedVersion: record.version, changes: changed, notifyAssignments: false })
      guards.push(...change.guards)
      rows.push(record)
    } catch (error) {
      // Authority, stale snapshots, transport and configuration failures still fail the whole request.
      if (!(error instanceof AdmissionError) || error.code !== 'validation') throw error
      errors.push({ row, label, message: error.message })
    }
  }
  return { rows, errors, guards, warnings }
}
