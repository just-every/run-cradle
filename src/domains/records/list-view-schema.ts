import { z } from 'zod'
import { filterSchema, idSchema } from './validators'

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
