import { z } from 'zod'
import type { Field } from './contracts'

export const formulaDecimalPlaces = 32
// ECMA-402's currency picker omits several ISO 4217 fund, metal and special-purpose codes.
const supplementalCurrencies = [
  'BOV', 'CHE', 'CHW', 'CLF', 'COU', 'MXV', 'USN', 'UYI', 'UYW', 'VED', 'XAG', 'XAU',
  'XBA', 'XBB', 'XBC', 'XBD', 'XPD', 'XPT', 'XTS', 'XUA', 'XXX',
]
export const currencyCodes = [...new Set([...Intl.supportedValuesOf('currency'), ...supplementalCurrencies])].sort()
const places = z.number().int().min(0).max(formulaDecimalPlaces)
const timeZone = z.string().max(100).refine(value => {
  if (value === 'viewer') return true
  if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}, 'Choose Viewer local time or a valid IANA time zone.')

export const formulaFormatSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('decimal'), places, grouping: z.boolean() }).strict(),
  z.object({ kind: z.literal('currency'), places, currency: z.enum(currencyCodes).optional() }).strict(),
  z.object({ kind: z.literal('percent'), places }).strict(),
  z.object({ kind: z.literal('duration'), style: z.enum(['minutes', 'seconds', 'tenths']) }).strict(),
  z.object({
    kind: z.literal('date'),
    style: z.enum(['us', 'iso', 'european', 'friendly']),
    clock: z.enum(['12', '24']).optional(),
    timeZone: timeZone.optional(),
  }).strict(),
])

export type FormulaFormat = z.infer<typeof formulaFormatSchema>

export function formulaFormatFits(format: FormulaFormat, type: Field['resultType']): boolean {
  switch (format.kind) {
    case 'decimal':
    case 'percent':
      return type === 'number'
    case 'currency':
      return type === 'number' || (type === 'money' && format.currency === undefined)
    case 'duration':
      return type === 'number' || type === 'duration'
    case 'date':
      return type === 'instant' || (type === 'date' && !format.clock && !format.timeZone)
  }
}

export function validateFormulaFormat(field: Field) {
  if (field.formulaFormat && (field.type !== 'computed' || field.expression?.kind === 'rollup' ||
      !formulaFormatFits(field.formulaFormat, field.resultType))) {
    throw new Error('Result format must match the formula result type.')
  }
}
