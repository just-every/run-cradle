import { z } from 'zod'
import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { createUlid } from '../shared/ids'

const priceDecimal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 32 })
export const companyPrice = (price: number) => priceDecimal.format(price)

const companyProfile = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  about: z.string().trim().min(1).max(500).optional(),
  email: z.email().optional(),
  phone: z.string().trim().min(1).max(40).optional(),
  address: z.string().trim().min(1).max(300).optional(),
  website: z.url({ protocol: /^https?$/ }).optional(),
  offers: z.array(z.object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2000).optional(),
    price: z.number().nonnegative().refine(price => price < 1e128 && Number(companyPrice(price)) === price,
      'Price exceeds the precision supported by a Cradle number field').optional(),
    minutes: z.number().int().min(5).max(1440).optional(),
  })).max(50).optional(),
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
