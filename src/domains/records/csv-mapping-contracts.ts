export type CsvColumnMapping = { column: string; fieldId: string }
// A single field retains the original request and stored mapping shape.
// Only an explicit empty list means create every row without matching.
export type CsvMatch = { mergeFieldId: string } | { mergeFieldIds: string[] }
export function csvMatchFields(match: CsvMatch): string[] {
  return 'mergeFieldIds' in match ? match.mergeFieldIds : [match.mergeFieldId]
}
export function csvMatchInput(ids: string[]): CsvMatch {
  return ids.length === 1 ? { mergeFieldId: ids[0]! } : { mergeFieldIds: ids }
}
export const csvMatchTypes = ['text', 'number', 'date', 'select']

export type CsvImportMapping = CsvMatch & { mapping: CsvColumnMapping[] }
export function sameCsvMapping(saved: CsvImportMapping, current: CsvImportMapping): boolean {
  const savedFields = csvMatchFields(saved), currentFields = csvMatchFields(current)
  const assignments = new Map(saved.mapping.map(({ column, fieldId }) => [column, fieldId]))
  return savedFields.length === currentFields.length && savedFields.every((id, index) => id === currentFields[index])
    && assignments.size === current.mapping.length && current.mapping.every(({ column, fieldId }) => assignments.get(column) === fieldId)
}

export type CsvSavedMapping = CsvImportMapping & {
  id: string; sourceName: string; version: number; createdAt: string; updatedAt: string
}
export type CsvMappingChoice = Pick<CsvSavedMapping, 'id' | 'sourceName' | 'version' | 'updatedAt'> & { available: boolean; problem?: string }
