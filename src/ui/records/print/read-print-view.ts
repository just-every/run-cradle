import type { ViewResult, RecordRow } from '../../../domains/records/contracts'
import type { Page } from '../../../contracts/primitives'
import { readApi } from '../../shared/api'
import { createSummaryAccumulator } from '../../../domains/records/view-summary-accumulator'

export const printViewGroups = (view: ViewResult['view']) =>
  [...new Set([...view.groupBy, ...(view.display === 'board' && view.layout.boardFieldId ? [view.layout.boardFieldId] : [])])]

export async function readPrintView(viewId: string, signal: AbortSignal) {
  const path = `/api/v1/views/${encodeURIComponent(viewId)}/query`
  const read = async (cursor?: string) => (await readApi<ViewResult>(path, {
    method: 'POST', body: JSON.stringify({ limit: 200, includeGroups: false, cursor }),
  }, signal)).data

  const initial = await read()
  const { view, schema } = initial
  const fields = new Map(schema.fields.map(field => [field.id, field]))
  const groupBy = printViewGroups(view)
  const summaries = (view.summaries ?? []).map(choice => ({
    field: fields.get(choice.fieldId)!,
    aggregate: choice.aggregate,
    accumulator: createSummaryAccumulator(fields.get(choice.fieldId)!),
  }))
  const groups = new Map<string, RecordRow[]>()
  const seen = new Set<string>()
  const changed = () => new Error('The saved view or its records changed. Read the print preview again.')

  function collect(page: Page<RecordRow>) {
    if (page.total.kind !== initial.records.total.kind || page.total.value !== initial.records.total.value) throw changed()
    for (const row of page.items) {
      if (seen.has(row.id)) throw changed()
      seen.add(row.id)
      for (const { accumulator } of summaries) accumulator.add(row)
      const key = JSON.stringify(groupBy.map(id => row.fields[id]))
      const group = groups.get(key)
      if (group) group.push(row)
      else groups.set(key, [row])
    }
  }

  collect(initial.records)
  let cursor = initial.records.nextCursor
  while (cursor) {
    const next = await read(cursor)
    if (next.view.version !== view.version || next.schema.version !== schema.version ||
        next.schema.physicalRevision !== schema.physicalRevision ||
        next.schema.id !== schema.id || next.schema.appId !== schema.appId ||
        !next.records.items.length || next.records.nextCursor === cursor) throw changed()
    collect(next.records)
    cursor = next.records.nextCursor
  }
  const expected = initial.records.total
  if (expected.kind === 'exact' ? seen.size !== expected.value : seen.size < expected.value) throw changed()

  return {
    schema, view, groupBy, groups, total: seen.size,
    summaries: summaries.map(({ field, aggregate, accumulator }) => ({ field, aggregate, value: accumulator.result(aggregate) })),
  }
}

export type PrintView = Awaited<ReturnType<typeof readPrintView>>
