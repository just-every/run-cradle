import { AdmissionError } from '../admission/errors'
import type { RequestContext } from '../authority/ports'
import { encodeCsvRecord } from '../portability/csv'
import type { createRecordServices } from '../records/service.server'
import { prepareStreamExport } from '../records/stream-export.server'
import { createSummaryAccumulator } from '../records/view-summary-accumulator'

export async function prepareReportContent(db: D1Database, records: ReturnType<typeof createRecordServices>, ctx: RequestContext,
  request: { appId: string; entityId: string; viewId: string }, slotLabel: string) {
  const { context, view, fields, pages, guardsAtSend } = await prepareStreamExport(db, records, ctx, { ...request, query: {} }, true)
  const summaries = (view!.summaries ?? []).flatMap(choice => {
    const field = fields.find(field => field.id === choice.fieldId)
    return field ? [{ field, choice, accumulator: createSummaryAccumulator(field) }] : []
  })
  const encoder = new TextEncoder()
  const chunks = [encoder.encode(encodeCsvRecord(fields.map(field => field.label)))]
  let bytes = chunks[0]!.length
  let count = 0
  for await (const page of pages()) {
    for (const { row, display } of page) {
      const chunk = encoder.encode(encodeCsvRecord(display))
      bytes += chunk.length
      count++
      if (count > 10_000 || bytes > 5 * 1024 * 1024) {
        throw new AdmissionError('capacity_limit', 'The report exceeds 10,000 records or 5 MiB. Narrow the saved view before its next report.')
      }
      chunks.push(chunk)
      for (const summary of summaries) summary.accumulator.add(row)
    }
  }
  const csv = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    csv.set(chunk, offset)
    offset += chunk.byteLength
  }

  const details = summaries.flatMap(({ field, choice, accumulator }) => {
    const result = accumulator.result(choice.aggregate)
    return result.available ? [`${field.label} (${choice.aggregate}) — ${result.value}`] : []
  })
  // The view editor allows control characters that the mail adapters reject in headers.
  const mailName = (name: string) => name.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
  const name = mailName(view!.name)
  return {
    guardsAtSend,
    message: {
      subject: `Cradle report — ${name}`,
      text: [name, slotLabel, `${count} matching ${count === 1 ? 'record' : 'records'}`, ...details, '', 'The CSV is attached.'].join('\n'),
      attachments: [{ filename: mailName(context.filename), contentType: 'text/csv', content: csv }],
    },
  }
}
