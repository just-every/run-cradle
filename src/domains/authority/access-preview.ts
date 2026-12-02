import type { BaseRole } from '../records/manual/base-role'
import type { AuthorityFilter } from './contracts'

export const accessPreviewPath = '/api/v1/authority/access-preview'

export type AccessPreviewOptions = {
  people: { id: string; name: string; email: string | null }[]
  roles: readonly BaseRole[]
  tables: { id: string; label: string }[]
}
export type AccessPreviewField = {
  id: string
  label: string
  filterType?: 'text' | 'number' | 'boolean' | 'date' | 'select'
  options?: { id: string; label: string }[]
}
export type AccessPreviewRules = {
  revision: string
  fields: AccessPreviewField[]
  rules: {
    id: string
    effect: 'allow' | 'deny'
    rowScope: 'all' | 'none' | 'filtered'
    readableFieldIds: string[]
  }[]
}
export type AccessPreviewDraft = {
  ruleId?: string
  effect: 'allow' | 'deny'
  rows?: AuthorityFilter
  readableFieldIds: string[]
}
export type AccessPreviewChange = 'gained' | 'lost' | 'retained'
export type AccessPreviewFieldChange = { gained: string[]; lost: string[] }
export type AccessPreviewResult = {
  fields: Record<AccessPreviewChange, AccessPreviewFieldChange>
  rows: { id: string; label: string | null; change: AccessPreviewChange }[]
  nextCursor: string | null
}
