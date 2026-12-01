import type { CellValue } from '../../contracts/primitives'
import type { Field } from './contracts'
import { decimal, format as exactText } from './exact'
import type { FormulaFormat } from './formula-format-schema'

const pad = (value: bigint) => String(value).padStart(2, '0')

function durationText(value: string, style: Extract<FormulaFormat, { kind: 'duration' }>['style']): string {
  const { units, scale } = decimal(value)
  const tenths = (units < 0n ? -units : units) * 10n / 10n ** BigInt(scale)
  const seconds = tenths / 10n
  const shown = style === 'minutes' ? seconds / 60n : style === 'seconds' ? seconds : tenths
  const sign = units < 0n && shown > 0n ? '-' : ''
  const minutes = sign + seconds / 3600n + ':' + pad(seconds / 60n % 60n)
  if (style === 'minutes') return minutes
  const withSeconds = minutes + ':' + pad(seconds % 60n)
  return style === 'tenths' ? withSeconds + '.' + tenths % 10n : withSeconds
}

function dateText(value: string, format: Extract<FormulaFormat, { kind: 'date' }>, zone: string): string {
  const dateOnly = value.length === 10
  const timeZone = dateOnly ? 'UTC' : formulaTimeZone(format, zone)
  const clock = dateOnly ? undefined : format.clock
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    era: 'short',
    month: format.style === 'friendly' ? 'long' : '2-digit',
    day: format.style === 'friendly' ? 'numeric' : '2-digit',
    ...(clock ? { hour: 'numeric', minute: '2-digit', hourCycle: clock === '12' ? 'h12' : 'h23' } : {}),
  }).formatToParts(new Date(value))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)!.value
  const day = part('day'), month = part('month'), eraYear = part('year'), bc = part('era') === 'BC'
  const calendarYear = bc ? 1 - Number(eraYear) : Number(eraYear)
  const year = calendarYear < 0 || calendarYear > 9999
    ? (calendarYear < 0 ? '-' : '+') + String(Math.abs(calendarYear)).padStart(6, '0')
    : String(calendarYear).padStart(4, '0')
  const dates = { us: `${month}/${day}/${year}`, iso: `${year}-${month}-${day}`, european: `${day}/${month}/${year}`, friendly: `${month} ${day}, ${bc ? eraYear + ' BC' : year}` }
  if (!clock) return dates[format.style]
  const hour = clock === '24' ? part('hour').padStart(2, '0') : part('hour')
  return `${dates[format.style]} ${hour}:${part('minute')}${clock === '12' ? ' ' + part('dayPeriod') : ''}`
}

export function formulaTimeZone(format: Extract<FormulaFormat, { kind: 'date' }>, viewerZone: string): string {
  return !format.timeZone || format.timeZone === 'viewer' ? viewerZone : format.timeZone
}

/** Format an available result using field metadata and the caller's display zone. */
export function formatFormulaResult(field: Field | undefined, value: CellValue, zone = 'UTC'): string | undefined {
  const format = field?.formulaFormat
  if (!format || value === null) return undefined
  if (format.kind === 'date' && typeof value === 'string') return dateText(value, format, zone)
  if (format.kind === 'duration' && typeof value === 'string') return durationText(value, format.style)
  if (format.kind === 'date' || format.kind === 'duration') return undefined

  const money = typeof value === 'object' && !Array.isArray(value) && 'minor' in value ? value : undefined
  const raw = money ? exactText({ units: BigInt(money.minor), scale: money.scale }) : value
  if (typeof raw !== 'string') return undefined
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: format.places,
    maximumFractionDigits: format.places,
    ...(format.kind === 'decimal' ? { useGrouping: format.grouping } :
      format.kind === 'currency' ? { style: 'currency', currency: money?.currency ?? format.currency ?? 'USD' } :
      { style: 'percent' }),
  }).format(raw as `${number}`)
}
