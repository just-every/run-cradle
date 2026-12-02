import { z } from 'zod'
import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Money } from '../../contracts/primitives'
import { currency as workspaceCurrency } from '../../domains/channels/validators'
import { decimal } from '../../domains/records/exact'
import { createUlid } from '../shared/ids'
import { currencyScale } from '../shared/workspace-money'

const priceDecimal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 6 })
export function companyPrice(price: number, currency: string): Money {
  const scale = currencyScale(currency)
  const text = priceDecimal.format(price)
  if (Number(text) !== price || (text.split('.')[1]?.length ?? 0) > scale) {
    throw new Error(scale === 0
      ? `Prices in ${currency} must be whole amounts.`
      : `Prices in ${currency} must have at most ${scale} decimal places.`)
  }
  const amount = decimal(text)
  const minor = (amount.units * 10n ** BigInt(scale - amount.scale)).toString()
  if (minor.length > 128) throw new Error('Price exceeds the supported Cradle money amount.')
  return { minor, currency, scale }
}

// Match the plain-mailbox syntax accepted by RER setup.
const mailbox = z.email({ pattern: /^[a-zA-Z0-9.!+_%\-]+@[a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)+$/ }).max(254)

const companyProfile = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  about: z.string().trim().min(1).max(500).optional(),
  email: mailbox.optional(),
  currency: workspaceCurrency.optional(),
  phone: z.string().trim().min(1).max(40).optional(),
  address: z.string().trim().min(1).max(300).optional(),
  website: z.url({ protocol: /^https?$/ }).optional(),
  offers: z.array(z.object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2000).optional(),
    price: z.number().nonnegative().max(1e128, 'Price exceeds the supported Cradle money amount.').optional(),
    minutes: z.number().int().min(5).max(1440).optional(),
  })).max(50).optional(),
}).superRefine(({ currency, offers }, ctx) => {
  if (!currency || !offers) return
  for (const [index, { price }] of offers.entries()) {
    if (price === undefined) continue
    try {
      companyPrice(price, currency)
    } catch (error) {
      ctx.addIssue({ code: 'custom', path: ['offers', index, 'price'], message: (error as Error).message })
    }
  }
})
export type CompanyProfile = z.infer<typeof companyProfile>

export async function applyCompanyFirstRun({ DB }: { DB: D1Database }, content: FirstRunContent) {
  const fresh = 'NOT EXISTS(SELECT 1 FROM workspace) AND NOT EXISTS(SELECT 1 FROM oa_bootstrap) AND NOT EXISTS(SELECT 1 FROM cradle_company_start)'
  if (!await DB.prepare(`SELECT 1 WHERE ${fresh}`).first()) return

  const profile = companyProfile.parse(content)
  if (!Object.keys(profile).length) return
  const now = new Date().toISOString()
  await DB.batch([
    DB.prepare(`INSERT INTO cradle_company_start(singleton,profile_json,staged_at) SELECT 1,?,? WHERE ${fresh}`)
      .bind(JSON.stringify(profile), now),
    DB.prepare("INSERT INTO operation_audit(id,actor_id,app_id,action,feature,created_at) SELECT ?,NULL,NULL,'installation.company.stage','first-run',? WHERE changes()=1")
      .bind(createUlid(), now),
  ])
}

export async function readCompanyProfile(db: D1Database): Promise<CompanyProfile | undefined> {
  const row = await db.prepare('SELECT profile_json FROM cradle_company_start WHERE singleton=1').first<{ profile_json: string }>()
  return row ? companyProfile.parse(JSON.parse(row.profile_json)) : undefined
}
