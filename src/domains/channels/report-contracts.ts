import { z } from 'zod'
import { idSchema } from '../records/validators'

export const reportCadence = z.enum(['daily', 'weekly', 'monthly'])
export type ReportCadence = z.infer<typeof reportCadence>
export const reportChange = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('schedule'), recipientId: idSchema, cadence: reportCadence }).strict(),
  z.object({ operation: z.literal('stop'), reportId: idSchema }).strict(),
])

export type ReportRecipient = { id: string; name: string; email: string }
export type ReportDelivery = {
  state: 'dispatching' | 'accepted' | 'failed' | 'unknown'
  slotLabel: string
  receiptId: string | null
  error: string | null
}
export type SavedViewReports = {
  timezone: string
  mailReady: boolean
  recipients: ReportRecipient[]
  items: {
    id: string
    recipientId: string
    cadence: ReportCadence
    state: 'active' | 'paused' | 'stopped'
    latest: ReportDelivery | null
  }[]
}
