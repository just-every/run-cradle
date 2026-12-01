export const sharedViewPrefix = '/shared/views/'
export const sharedViewDocumentStatus = 'x-cradle-shared-view-status'
export const sharedViewToken = /^[A-Za-z0-9_-]{43}$/
export const sharedViewAction = /^\/shared\/views\/([^/]+)\/(unlock|csv)$/
export const sharedViewPath = (token: string) => sharedViewPrefix + token

export type ViewLink = {
  id: string
  createdAt: string
  expiresAt: string | null
  revokedAt: string | null
  definitionChanged: boolean
  passwordProtected: boolean
  allowCsv: boolean
}

export type SharedViewPage = {
  name: string
  columns: string[]
  rows: string[][]
  nextCursor: string | null
  allowCsv: boolean
}
