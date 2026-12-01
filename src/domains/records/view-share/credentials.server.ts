import { z } from 'zod'
import { createUlid } from '../../../core/shared/ids'
import { AdmissionError } from '../../admission/errors'
import { and, trustedPredicate } from '../../admission/sql.server'
import { digest, randomSecret } from '../../authority/crypto.server'
import { principalGuards } from '../../authority/guards.server'
import type { RequestContext } from '../../authority/ports'
import type { EntitySchema, View } from '../contracts'
import { idSchema, instantSchema } from '../validators'
import { sharedViewPath, sharedViewPrefix, sharedViewToken, type ViewLink } from './contracts'
import { embedOriginsSchema } from './embed-origins'
import { protectPassword } from './password.server'

const forever = 253402300799000
const passwordSchema = z.string().min(1).max(256)
export const unlockInput = z.object({ password: passwordSchema }).strict()
export const createLinkInput = z.object({
  fieldIds: z.array(idSchema).min(1).max(500).refine(ids => new Set(ids).size === ids.length, 'Select each column once.'),
  password: passwordSchema.optional(),
  expiresAt: instantSchema.optional(),
  allowCsv: z.boolean().default(false),
  embedOrigins: embedOriginsSchema,
}).strict()
export type CreateLinkInput = z.infer<typeof createLinkInput>

const shareScope = z.object({
  appId: idSchema,
  viewId: idSchema,
  viewVersion: z.number().int().positive(),
  entityId: idSchema,
  schemaVersion: z.number().int().positive(),
  physicalRevision: z.string(),
  nativeVersion: z.number().int().positive(),
  fieldIds: z.array(idSchema).min(1).max(500),
  allowCsv: z.boolean(),
  embedOrigins: embedOriginsSchema,
  password: z.object({ salt: z.string(), hash: z.string() }).optional(),
})
type ShareScope = z.infer<typeof shareScope>
type StoredLink = {
  id: string; principal_id: string; human_id: string; created_at: number; expires_at: number
  revoked_at: number | null; authentication_epoch: number; scopes_json: string
}
type Publication = Pick<ShareScope, 'appId' | 'viewId' | 'viewVersion' | 'entityId' | 'schemaVersion' | 'physicalRevision'>
const readScope = (row: StoredLink) => shareScope.parse(JSON.parse(row.scopes_json)[0])

export const unavailable = () => new AdmissionError('not_found', 'This shared view is unavailable.')

export function publication(view: View, schema: EntitySchema): Publication {
  return { appId: view.appId, viewId: view.id, viewVersion: view.version, entityId: view.entityId, schemaVersion: schema.version, physicalRevision: schema.physicalRevision }
}

export function viewFence(view: Pick<View, 'id' | 'version' | 'appId' | 'entityId'>, owner: string) {
  return trustedPredicate("EXISTS(SELECT 1 FROM record_views WHERE id=? AND owner_id=? AND version=? AND app_id=? AND entity_id=? AND visibility<>'deleted' AND deleted_at IS NULL)", [view.id, owner, view.version, view.appId, view.entityId])
}

export function publicationFence(scope: Publication, owner: string) {
  return and(
    viewFence({ ...scope, id: scope.viewId, version: scope.viewVersion }, owner),
    trustedPredicate(`EXISTS(SELECT 1 FROM record_schemas s WHERE s.id=? AND s.app_id=? AND s.version=? AND s.physical_revision=?
      AND NOT EXISTS(SELECT 1 FROM record_trash t WHERE t.app_id=s.app_id AND t.entity_id=s.id AND t.kind='table'))`,
    [scope.entityId, scope.appId, scope.schemaVersion, scope.physicalRevision]),
  )
}

const activeNative = "FROM cradle_base_operators m JOIN oa_operators o ON o.id=m.base_id WHERE m.principal_id=? AND o.status='active'"
const iso = (ms: number) => new Date(ms).toISOString()
function link(row: StoredLink, scope: ShareScope): Omit<ViewLink, 'definitionChanged'> {
  return { id: row.id, createdAt: iso(row.created_at), expiresAt: row.expires_at === forever ? null : iso(row.expires_at), revokedAt: row.revoked_at === null ? null : iso(row.revoked_at), passwordProtected: !!scope.password, allowCsv: scope.allowCsv, embedOrigins: scope.embedOrigins }
}

export function viewLinkCredentials(db: D1Database, origin: string) {
  const audience = origin + sharedViewPrefix
  const listing = "principal_id=? AND audience=? AND json_extract(scopes_json,'$[0].viewId')=?"

  async function list(ctx: RequestContext, view: View, current: Publication, guards: ReturnType<typeof principalGuards>) {
    const guard = and(...guards)
    const rows = await db.prepare(`SELECT * FROM authority_credentials WHERE ${listing} AND ${guard.sql} ORDER BY created_at DESC,id DESC`)
      .bind(ctx.principal.id, audience, view.id, ...guard.values).all<StoredLink>()
    return { items: rows.results.map(row => {
      const scope = readScope(row)
      const definitionChanged = scope.viewVersion !== current.viewVersion || scope.schemaVersion !== current.schemaVersion || scope.physicalRevision !== current.physicalRevision
      return { ...link(row, scope), definitionChanged }
    }) }
  }

  async function create(ctx: RequestContext, scope: Publication, input: CreateLinkInput, guards: ReturnType<typeof principalGuards>) {
    const now = Date.now(), expiry = input.expiresAt ? Date.parse(input.expiresAt) : forever
    if (expiry <= now) throw new AdmissionError('validation', 'Choose an expiry in the future.')
    const principal = ctx.principal.id
    const native = await db.prepare('SELECT o.version ' + activeNative).bind(principal).first<{ version: number }>()
    if (!native) throw unavailable()
    const id = createUlid(), token = randomSecret()
    const password = input.password === undefined ? undefined : await protectPassword(input.password)
    const scopeJson = JSON.stringify([{ ...scope, fieldIds: input.fieldIds, allowCsv: input.allowCsv, embedOrigins: input.embedOrigins, password, nativeVersion: native.version, actions: [], purposes: input.allowCsv ? ['read', 'export'] : ['read'] }])
    const guard = and(...guards, publicationFence(scope, principal), trustedPredicate(`EXISTS(SELECT 1 ${activeNative} AND o.version=?)`, [principal, native.version]))
    const [written] = await db.batch([
      db.prepare(`INSERT INTO authority_credentials(id,principal_id,token_hash,audience,scopes_json,created_at,expires_at,authentication_epoch)
        SELECT ?,?,?,?,?,?,?,? WHERE ${guard.sql} AND ?>unixepoch('subsec')*1000`).bind(id, principal, await digest(token), audience, scopeJson, now, expiry, ctx.principal.authenticationEpoch, ...guard.values, expiry),
      db.prepare("INSERT INTO operation_audit(id,actor_id,app_id,action,created_at) SELECT ?,?,?,'view.share.issue',? WHERE EXISTS(SELECT 1 FROM authority_credentials WHERE id=?)")
        .bind(createUlid(), principal, scope.appId, ctx.now, id),
    ])
    if (written?.meta.changes !== 1) throw unavailable()
    return { id, url: origin + sharedViewPath(token), embedOrigins: input.embedOrigins }
  }

  async function revoke(ctx: RequestContext, view: View, id: string, guards: ReturnType<typeof principalGuards>) {
    const guard = and(...guards), key = [ctx.principal.id, audience, view.id, id, ...guard.values]
    const eligible = `${listing} AND id=? AND ${guard.sql}`
    const [, updated] = await db.batch([
      db.prepare(`INSERT INTO operation_audit(id,actor_id,app_id,action,created_at) SELECT ?,?,?,'view.share.revoke',?
        WHERE EXISTS(SELECT 1 FROM authority_credentials WHERE ${eligible} AND revoked_at IS NULL)`)
        .bind(createUlid(), ctx.principal.id, view.appId, ctx.now, ...key),
      db.prepare(`UPDATE authority_credentials SET revoked_at=?,version=version+1 WHERE ${eligible} AND revoked_at IS NULL`)
        .bind(Date.now(), ...key),
    ])
    if (!updated?.meta.changes && !await db.prepare(`SELECT 1 FROM authority_credentials WHERE ${eligible} AND revoked_at IS NOT NULL`).bind(...key).first()) throw unavailable()
    return { id, revoked: true }
  }

  async function lookup(token: string) {
    if (!sharedViewToken.test(token)) throw unavailable()
    const row = await db.prepare(`SELECT c.*,p.human_id FROM authority_credentials c
      JOIN authority_principals p ON p.id=c.principal_id JOIN operators local ON local.id=p.human_id
      JOIN cradle_base_operators m ON m.principal_id=p.id JOIN oa_operators o ON o.id=m.base_id
      WHERE c.token_hash=? AND c.audience=? AND c.revoked_at IS NULL AND c.expires_at>?
      AND p.kind='human' AND p.state='active' AND p.authentication_epoch=c.authentication_epoch
      AND local.active=1 AND o.status='active' AND o.version=json_extract(c.scopes_json,'$[0].nativeVersion')`)
      .bind(await digest(token), audience, Date.now()).first<StoredLink>()
    if (!row) throw unavailable()
    const scope = readScope(row)
    const ctx: RequestContext = {
      principal: { id: row.principal_id, kind: 'human', humanId: row.human_id, sessionId: null, credentialId: row.id,
        authenticationEpoch: row.authentication_epoch, issuedAt: iso(row.created_at), expiresAt: iso(row.expires_at) },
      now: iso(Date.now()), requestId: createUlid(), ingress: 'http',
    }
    const guards = [...principalGuards(ctx), publicationFence(scope, row.principal_id),
      trustedPredicate(`EXISTS(SELECT 1 ${activeNative} AND o.version=?) AND EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)`,
        [row.principal_id, scope.nativeVersion, row.human_id])]
    return { ctx, scope, guards, id: row.id, expiry: row.expires_at }
  }

  return { list, create, revoke, lookup }
}
