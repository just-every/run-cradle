import { z } from 'zod'
import { filterSchema, idSchema } from './validators'
import type { ListLevel } from './contracts'

export const maxListChildLevels = 4

export const listLevelsSchema = z.array(z.object({
  entityId: idSchema,
  parentFieldId: idSchema,
  titleFieldId: idSchema,
  fields: z.array(idSchema).max(500),
  filter: filterSchema,
  sort: z.array(z.object({ fieldId: idSchema, direction: z.enum(['asc', 'desc']) }).strict()).max(10),
}).strict()).max(maxListChildLevels)

export const listBranchInput = z.object({
  path: z.array(idSchema).min(1).max(maxListChildLevels),
  cursor: z.string().max(20000).optional(),
}).strict()

export const listMoveInput = z.object({
  viewId: idSchema,
  source: z.array(idSchema).min(1).max(maxListChildLevels + 1),
  destination: z.array(idSchema).max(maxListChildLevels),
}).strict()

export function validListSequence(root: string, levels: ListLevel[]) {
  const first = levels[0]
  if (!first) return false
  if (first.entityId === root) {
    return levels.every(level => level.entityId === root && level.parentFieldId === first.parentFieldId)
  }
  return new Set([root, ...levels.map(level => level.entityId)]).size === levels.length + 1
}
