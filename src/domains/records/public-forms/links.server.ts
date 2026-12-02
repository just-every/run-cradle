import { createUlid } from '../../../core/shared/ids'
import { stableId } from '../../construction/source'
import { AdmissionError } from '../../admission/errors'
import { and, trustedPredicate } from '../../admission/sql.server'
import { digest, randomSecret, signToken } from '../../authority/crypto.server'
import { principalGuards } from '../../authority/guards.server'
import type { PolicyPort, RequestContext } from '../../authority/ports'
import type { createRecordMetadata } from '../metadata.server'
import { assertGuards } from '../fence.server'
import { publicFormPath, type PublicFormLinkAction } from './contracts'

const audience = 'public-record-form-v1'
const expiresAt = 253402300799000 // The owner controls link lifetime.
const tokenPattern = /^[A-Za-z0-9_-]{40,170}\.[A-Za-z0-9_-]{43}$/
export const unavailable = (): never => { throw new AdmissionError('not_found', 'This form link is unavailable.') }

type LinkScope = {
  appId: string; formId: string; formVersion: number; schemaVersion: number; nativeVersion: number; nonce: string
  actions: string[]; purposes: string[]
}
type Credential = { id: string; principal_id: string; human_id: string; authentication_epoch: number; created_at: number; expires_at: number; token_hash: string; scopes_json: string }

export function createPublicFormLinks(db: D1Database, metadata: ReturnType<typeof createRecordMetadata>, policy: PolicyPort,
  config: { origin: string; signingKey: string; siteKey?: string; secret?: string }) {
  const tokenFor = (nonce: string) => signToken({ purpose: audience, nonce }, config.signingKey)
  // Keep the form generation, exact owner, and active native credential in the write fence.
  const live = `FROM authority_credentials c
    JOIN authority_principals p ON p.id=c.principal_id
    JOIN operators local ON local.id=p.human_id
    JOIN cradle_base_operators m ON m.principal_id=p.id
    JOIN oa_operators o ON o.id=m.base_id
    JOIN record_forms f ON f.id=json_extract(c.scopes_json,'$[0].formId')
    JOIN record_schemas s ON s.id=f.entity_id AND s.app_id=f.app_id
    WHERE c.audience=? AND c.token_hash=? AND c.revoked_at IS NULL AND c.expires_at>unixepoch('subsec')*1000
    AND p.kind='human' AND p.state='active' AND p.authentication_epoch=c.authentication_epoch AND local.active=1
    AND o.status='active' AND o.version=json_extract(c.scopes_json,'$[0].nativeVersion')
    AND f.owner_id=p.id AND f.deleted_at IS NULL AND f.app_id=json_extract(c.scopes_json,'$[0].appId')
    AND f.version=json_extract(c.scopes_json,'$[0].formVersion') AND s.version=json_extract(c.scopes_json,'$[0].schemaVersion')
    AND NOT EXISTS(SELECT 1 FROM record_trash t WHERE t.app_id=f.app_id AND t.entity_id=f.entity_id AND t.kind='table')`
  const liveGuard = (hash: string) => trustedPredicate(`EXISTS(SELECT 1 ${live})`, [audience, hash])

  async function open(token: string) {
    if (!config.siteKey || !config.secret || !tokenPattern.test(token)) return unavailable()
    const hash = await digest(token)
    const credential = await db.prepare(`SELECT c.*,p.human_id ${live}`).bind(audience, hash).first<Credential>()
    if (!credential) return unavailable()
    const [link] = JSON.parse(credential.scopes_json) as [LinkScope]
    if (token !== await tokenFor(link.nonce)) return unavailable()
    const ctx: RequestContext = {
      principal: { id: credential.principal_id, kind: 'human', humanId: credential.human_id, sessionId: null,
        credentialId: credential.id, authenticationEpoch: credential.authentication_epoch,
        issuedAt: new Date(credential.created_at).toISOString(), expiresAt: new Date(credential.expires_at).toISOString() },
      requestId: createUlid(), now: new Date().toISOString(), ingress: 'http',
    }
    return { ctx, link, guard: liveGuard(hash), siteKey: config.siteKey }
  }

  async function manage(ctx: RequestContext, formId: string, action?: PublicFormLinkAction) {
    if (ctx.principal.kind !== 'human' || !ctx.principal.baseSessionId || ctx.principal.credentialId) {
      throw new AdmissionError('forbidden', 'A native operator session is required.')
    }
    const owner = await db.prepare(`SELECT f.version,o.version AS native_version
      FROM record_forms f JOIN cradle_base_operators m ON m.principal_id=f.owner_id
      JOIN oa_operators o ON o.id=m.base_id
      WHERE f.id=? AND f.owner_id=? AND f.deleted_at IS NULL AND o.status='active'`)
      .bind(formId, ctx.principal.id).first<{ version: number; native_version: number }>()
    if (!owner) return unavailable()
    const id = await stableId({ audience, formId })
    const old = await db.prepare('SELECT token_hash,scopes_json,version FROM authority_credentials WHERE id=? AND audience=? AND principal_id=?')
      .bind(id, audience, ctx.principal.id).first<{ token_hash: string; scopes_json: string; version: number }>()
    const ownerGuard = trustedPredicate('EXISTS(SELECT 1 FROM record_forms WHERE id=? AND owner_id=? AND version=? AND deleted_at IS NULL)',
      [formId, ctx.principal.id, owner.version])
    const authority = [...principalGuards(ctx), ownerGuard]
    await assertGuards(db, authority)
    let url: string | null = null
    if (old && config.siteKey && config.secret && await db.prepare(`SELECT 1 ${live}`).bind(audience, old.token_hash).first()) {
      const [scope] = JSON.parse(old.scopes_json) as [LinkScope]
      const token = await tokenFor(scope.nonce)
      if (await digest(token) === old.token_hash) url = `${config.origin}${publicFormPath}/${token}`
    }
    // Closing needs only current ownership. It still works after a schema or account change disables sharing.
    if (action === 'close') {
      if (old) {
        const fence = and(...authority)
        const result = await db.prepare(`UPDATE authority_credentials SET revoked_at=?,version=version+1
          WHERE id=? AND version=? AND ${fence.sql}`).bind(Date.parse(ctx.now), id, old.version, ...fence.values).run()
        if (result.meta.changes !== 1) throw new AdmissionError('version_conflict', 'The form link changed. Reload the form.')
      }
      return { url: null, publishProblem: null }
    }

    const { form, schema, guard, authorityGuards } = await metadata.formGuard(ctx, formId)
    const omittedRequired = schema.fields.find(field => field.required && field.type !== 'computed'
      && !form.fields.some(item => item.fieldId === field.id))
    const publishProblem = !config.siteKey || !config.secret ? 'Configure TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY to publish forms.'
      : form.submitAction !== 'record.create' || !form.fields.length ? 'Choose a saved form that creates records.'
      : form.schema.fields.some(field => ['attachment', 'relation', 'person'].includes(field.type))
        ? 'Public forms do not support attachment, linked-record, or person fields.'
        : omittedRequired ? 'Include every required table field before publishing.' : null
    if (!action) return { url, publishProblem }
    if (publishProblem) throw new AdmissionError('validation', publishProblem)
    if (action === 'publish' && url) return { url, publishProblem }
    if (action === 'rotate' && !url) return unavailable()
    const scope: LinkScope = { appId: form.appId, formId, formVersion: form.version, schemaVersion: form.schema.version,
      nativeVersion: owner.native_version, nonce: randomSecret(), actions: ['record.create', 'form.submit'], purposes: ['read'] }
    const permit = await policy.authorize(ctx, { appId: form.appId, targetEntityId: form.entityId, action: 'form.submit',
      fieldIds: form.fields.map(field => field.fieldId), expected: [], cost: [], inputHash: '0'.repeat(64) })
    const token = await tokenFor(scope.nonce)
    const fence = and(...authority, guard, ...authorityGuards, ...permit.guards, trustedPredicate(
      'EXISTS(SELECT 1 FROM record_schemas WHERE app_id=? AND id=? AND version=?)', [form.appId, form.entityId, form.schema.version]))
    const result = await db.prepare(`INSERT INTO authority_credentials
      (id,principal_id,token_hash,audience,scopes_json,created_at,expires_at,authentication_epoch)
      SELECT ?,?,?,?,?,?,?,? WHERE ${fence.sql}
      ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,scopes_json=excluded.scopes_json,
        created_at=excluded.created_at,authentication_epoch=excluded.authentication_epoch,revoked_at=NULL,version=authority_credentials.version+1
      WHERE authority_credentials.version=? AND authority_credentials.audience=excluded.audience
        AND authority_credentials.principal_id=excluded.principal_id`)
      .bind(id, ctx.principal.id, await digest(token), audience, JSON.stringify([scope]), Date.parse(ctx.now), expiresAt,
        ctx.principal.authenticationEpoch, ...fence.values, old?.version ?? 0).run()
    if (result.meta.changes !== 1) throw new AdmissionError('version_conflict', 'The form link changed. Reload the form.')
    return { url: `${config.origin}${publicFormPath}/${token}`, publishProblem }
  }
  return { open, manage }
}
