import { scheduleSlot } from '../automations/schedule-clock'
import type { ReportCadence } from './report-contracts'

/** Use the native schedule calendar, including coalescing missed and repeated local minutes. */
export function reportSlot(at: number, timezone: string, cadence: ReportCadence) {
  const time = '09:00'
  return scheduleSlot(at, timezone, '1970-01-01T00:00:00Z',
    cadence === 'daily' ? { unit: 'daily', time } :
      cadence === 'weekly' ? { unit: 'weekly', weekday: 1, time } :
        { unit: 'monthly', day: 1, time }) ?? 0
}
