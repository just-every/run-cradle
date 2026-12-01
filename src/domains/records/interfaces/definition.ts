import { z } from 'zod'
import type { Cell } from '../../../contracts/primitives'
import type { Field } from '../contracts'
import { idSchema } from '../validators'

const title = z.string().trim().min(1).max(120)
export const interfaceLimits = { tabs: 6, sections: 6, members: 100 } as const
const sectionSchema = z.object({
  id: idSchema, title, viewId: idSchema, showDetails: z.boolean(),
  viewerFieldId: idSchema.optional(),
}).strict()
const tabSchema = z.object({
  id: idSchema, title, sections: z.array(sectionSchema).min(1).max(interfaceLimits.sections),
}).strict()
export const layoutSchema = z.object({ title, tabs: z.array(tabSchema).min(1).max(interfaceLimits.tabs) })
  .strict().refine(({ tabs }) => {
    const ids = tabs.flatMap(tab => [tab.id, ...tab.sections.map(section => section.id)])
    return new Set(ids).size === ids.length
  }, 'Tab and section IDs must be unique.')
const audienceSchema = z.array(idSchema).min(1).max(interfaceLimits.members)
  .refine(ids => new Set(ids).size === ids.length, 'Choose each member once.')
export const interfaceVersion = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const expectedVersion = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1)
export const publishInterface = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('publish'), commandId: idSchema, expectedVersion, layout: layoutSchema, audience: audienceSchema }).strict(),
  z.object({ kind: z.literal('restore'), commandId: idSchema, expectedVersion: expectedVersion.min(1), version: interfaceVersion }).strict(),
])

export type InterfaceLayout = z.infer<typeof layoutSchema>
export type InterfaceSection = z.infer<typeof sectionSchema>
export type InterfaceMember = { id: string; name: string; email: string | null }
export type InterfaceOptions = {
  grids: { id: string; name: string; table: string; personFields: Pick<Field, 'id' | 'label'>[] }[]
  members: InterfaceMember[]
}
export type InterfaceSummary = { id: string; title: string; version: number }
export type InterfaceHistory = { version: number; title: string; authorName: string; publishedAt: string }
export type InterfacePageData = InterfaceSummary & {
  tabs: { id: string; title: string; sections: Pick<InterfaceSection, 'id' | 'title' | 'showDetails'>[] }[]
  editor?: { layout: InterfaceLayout; audience: string[]; authorName: string; publishedAt: string }
}
export type InterfaceRecord = { id: string; fields: Record<string, Cell> }
export type InterfaceGridData = { fields: Field[]; rows: InterfaceRecord[]; nextCursor: string | null }
export type InterfaceDetailData = { fields: Field[]; row: InterfaceRecord }
