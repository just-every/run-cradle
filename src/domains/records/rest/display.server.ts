import type { RecordRow } from '../contracts'
import type { EntityDescriptor } from '../descriptors.server'
import { formatFormulaResult } from '../formula-format'

export async function restDisplayZone(db: D1Database, descriptor: EntityDescriptor): Promise<string> {
  const usesViewerZone = descriptor.schema.fields.some(field =>
    field.resultType === 'instant' && field.formulaFormat?.kind === 'date' &&
    (!field.formulaFormat.timeZone || field.formulaFormat.timeZone === 'viewer'))
  if (!usesViewerZone) return 'UTC'
  const workspace = await db.prepare('SELECT timezone FROM workspace LIMIT 1').first<{ timezone: string }>()
  return workspace?.timezone ?? 'UTC'
}

export function formatRestRecord(row: RecordRow, descriptor: EntityDescriptor, zone: string): RecordRow {
  const fields = { ...row.fields }
  for (const [id, cell] of Object.entries(fields)) {
    if (cell.state !== 'value') continue
    const value = formatFormulaResult(descriptor.fields.get(id)?.field, cell.value, zone)
    if (value !== undefined) fields[id] = { state: 'value', value }
  }
  return { ...row, fields }
}
