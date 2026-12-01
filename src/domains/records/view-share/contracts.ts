export const sharedViewPrefix = '/shared/views/'
export const sharedViewDocumentStatus = 'x-cradle-shared-view-status'
export const sharedViewToken = /^[A-Za-z0-9_-]{43}$/
export const sharedViewAction = /^\/shared\/views\/([^/]+)\/(unlock|data|csv)$/
export const sharedViewCursorFormat = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
export const sharedViewCursorMaxLength = 1000
export const maxEmbedOrigins = 20
export const sharedViewPath = (token: string) => sharedViewPrefix + token

export type ViewLink = {
  id: string
  createdAt: string
  expiresAt: string | null
  revokedAt: string | null
  definitionChanged: boolean
  passwordProtected: boolean
  allowCsv: boolean
  embedOrigins: string[]
}

export type SharedViewPage = {
  name: string
  columns: string[]
  rows: string[][]
  nextCursor: string | null
  allowCsv: boolean
}

export type SharedViewDocument =
  | { state: 'ready'; page: SharedViewPage }
  | { state: 'password' | 'unavailable' | 'stale' | 'rate_limited' }
