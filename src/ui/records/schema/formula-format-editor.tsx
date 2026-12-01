import type { Field } from '../../../domains/records/contracts'
import { currencyCodes, formulaDecimalPlaces, formulaFormatFits, type FormulaFormat } from '../../../domains/records/formula-format-schema'

const formats: [string, FormulaFormat][] = [
  ['Decimal', { kind: 'decimal', places: 2, grouping: true }],
  ['Currency', { kind: 'currency', places: 2 }],
  ['Percent', { kind: 'percent', places: 1 }],
  ['Duration', { kind: 'duration', style: 'seconds' }],
  ['Date', { kind: 'date', style: 'us' }],
]

export function FormulaFormatEditor({ field, type, onChange }: {
  field: Field
  type: Field['resultType']
  onChange: (format: FormulaFormat | undefined) => void
}) {
  const choices = formats.filter(([, format]) => formulaFormatFits(format, type))
  if (!choices.length && !field.formulaFormat) return null
  const format = field.formulaFormat && formulaFormatFits(field.formulaFormat, type) ? field.formulaFormat : undefined
  const fixedZone = format?.kind === 'date' && format.timeZone !== undefined && format.timeZone !== 'viewer'

  return <div className="cr-stack">
    <label className="cr-field">Result format
      <select aria-label="Result format" value={format?.kind ?? (field.formulaFormat ? 'incompatible' : '')} onChange={e => onChange(choices.find(([, option]) => option.kind === e.target.value)?.[1])}>
        <option value="">Default</option>
        {field.formulaFormat && !format && <option value="incompatible" disabled>Current format needs a different result type</option>}
        {choices.map(([label, option]) => <option key={option.kind} value={option.kind}>{label}</option>)}
      </select>
    </label>
    {format && 'places' in format && <label className="cr-field">Decimal places
      <select aria-label="Decimal places" value={format.places} onChange={e => onChange({ ...format, places: Number(e.target.value) })}>
        {Array.from({ length: formulaDecimalPlaces + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </label>}
    {format?.kind === 'decimal' && <label className="cr-choice">
      <input type="checkbox" checked={format.grouping} onChange={e => onChange({ ...format, grouping: e.target.checked })} /> Use thousands separators
    </label>}
    {format?.kind === 'currency' && type === 'number' && <label className="cr-field">Currency code
      <select aria-label="Currency code" value={format.currency ?? 'USD'} onChange={e => onChange({ ...format, currency: e.target.value })}>
        {currencyCodes.map(code => <option key={code} value={code}>{code}</option>)}
      </select>
    </label>}
    {format?.kind === 'duration' && <label className="cr-field">Duration style
      <select aria-label="Duration style" value={format.style} onChange={e => onChange({ ...format, style: e.target.value as typeof format.style })}>
        <option value="minutes">h:mm</option><option value="seconds">h:mm:ss</option><option value="tenths">h:mm:ss.S</option>
      </select>
      <small>Formula values are in seconds.</small>
    </label>}
    {format?.kind === 'date' && <>
      <label className="cr-field">Date style
        <select aria-label="Date style" value={format.style} onChange={e => onChange({ ...format, style: e.target.value as typeof format.style })}>
          <option value="us">US (10/17/2026)</option><option value="iso">ISO (2026-10-17)</option>
          <option value="european">European (17/10/2026)</option><option value="friendly">Friendly (October 17, 2026)</option>
        </select>
      </label>
      {type === 'instant' && <>
        <label className="cr-field">Time display
          <select aria-label="Time display" value={format.clock ?? ''} onChange={e => onChange({ ...format, clock: (e.target.value || undefined) as typeof format.clock })}>
            <option value="">Date only</option><option value="12">12-hour</option><option value="24">24-hour</option>
          </select>
        </label>
        <label className="cr-field">Time zone
          <select aria-label="Time zone" value={fixedZone ? 'fixed' : 'viewer'} onChange={e => onChange({ ...format, timeZone: e.target.value === 'fixed' ? 'UTC' : 'viewer' })}>
            <option value="viewer">Viewer local time</option><option value="fixed">Fixed time zone</option>
          </select>
        </label>
        {fixedZone && <label className="cr-field">Fixed time zone
          <input aria-label="Fixed time zone" value={format.timeZone} maxLength={100} required placeholder="America/New_York" onChange={e => onChange({ ...format, timeZone: e.target.value })} />
          <small>Enter an IANA time zone such as America/New_York.</small>
        </label>}
      </>}
    </>}
  </div>
}
