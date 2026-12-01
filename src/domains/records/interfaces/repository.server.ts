import { AdmissionError } from '../../admission/errors'
import { registerTable, trustedPredicate } from '../../admission/sql.server'
import { layoutSchema, type InterfaceLayout, type InterfaceMember } from './definition'

export const versionsTable = registerTable('record_interface_versions', [
  'id', 'app_id', 'page_id', 'version', 'actor_id', 'definition_json', 'audience_json', 'created_at', 'updated_at',
])
type Stored = {
  id: string; page_id: string; version: number; definition_json: string; audience_json: string
  created_at: string; author_name: string | null
}
export type Published = {
  rowId: string; pageId: string; version: number; layout: InterfaceLayout; audience: string[]
  publishedAt: string; authorName: string; definitionJson: string; audienceJson: string
}
function published(row: Stored): Published {
  return {
    rowId: row.id, pageId: row.page_id, version: row.version, layout: layoutSchema.parse(JSON.parse(row.definition_json)),
    definitionJson: row.definition_json, audienceJson: row.audience_json,
    audience: JSON.parse(row.audience_json) as string[], publishedAt: row.created_at, authorName: row.author_name ?? 'Former member',
  }
}
const rowsWithAuthor = `SELECT v.*, o.name AS author_name FROM record_interface_versions v
 LEFT JOIN authority_principals p ON p.id = v.actor_id AND p.state <> 'erased'
 LEFT JOIN operators o ON o.id = p.human_id`
const latest = 'SELECT MAX(n.version) FROM record_interface_versions n WHERE n.app_id = v.app_id AND n.page_id = v.page_id'
const membersSql = `SELECT p.id, o.name, o.email FROM authority_memberships m
 JOIN authority_principals p ON p.id = m.principal_id AND p.kind = 'human' AND p.state = 'active'
 JOIN operators o ON o.id = p.human_id AND o.active = 1
 WHERE m.app_id = ? AND m.state = 'active'`

export function interfaceRepository(db: D1Database) {
  return {
    async list(appId: string, designer: boolean, principalId: string) {
      const { results } = await db.prepare(`SELECT v.page_id AS id, v.version, json_extract(v.definition_json, '$.title') AS title
        FROM record_interface_versions v WHERE v.app_id = ? AND v.version = (${latest})
        AND (? OR EXISTS (SELECT 1 FROM json_each(v.audience_json) WHERE value = ?))
        ORDER BY title COLLATE NOCASE, id`).bind(appId, Number(designer), principalId)
        .all<{ id: string; version: number; title: string }>()
      return results
    },
    async read(appId: string, pageId: string, version?: number) {
      const row = await db.prepare(`${rowsWithAuthor} WHERE v.app_id = ? AND v.page_id = ?
        AND v.version = COALESCE(?, (${latest}))`).bind(appId, pageId, version ?? null).first<Stored>()
      if (!row) throw new AdmissionError('not_found', 'Interface page not found.')
      return published(row)
    },
    async history(appId: string, pageId: string) {
      const { results } = await db.prepare(`${rowsWithAuthor} WHERE v.app_id = ? AND v.page_id = ?
        ORDER BY v.version DESC`).bind(appId, pageId).all<Stored>()
      return results.map(row => ({
        version: row.version, title: published(row).layout.title,
        authorName: row.author_name ?? 'Former member', publishedAt: row.created_at,
      }))
    },
    async members(appId: string) {
      const { results } = await db.prepare(membersSql + ' ORDER BY o.name COLLATE NOCASE, p.id')
        .bind(appId).all<InterfaceMember>()
      return results
    },
    audienceGuard(appId: string, audience: string[]) {
      return trustedPredicate(`NOT EXISTS (SELECT value FROM json_each(?) WHERE value NOT IN
        (SELECT id FROM (${membersSql})))`, [JSON.stringify(audience), appId])
    },
    versionGuard(appId: string, pageId: string, expected: number) {
      return trustedPredicate(`COALESCE((SELECT MAX(version) FROM record_interface_versions
        WHERE app_id = ? AND page_id = ?), 0) = ?`, [appId, pageId, expected])
    },
    readGuard(page: Published) {
      return trustedPredicate('EXISTS (SELECT 1 FROM record_interface_versions WHERE id = ? AND definition_json = ? AND audience_json = ?)',
        [page.rowId, page.definitionJson, page.audienceJson])
    },
  }
}
