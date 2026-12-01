import type { Ref } from '../../contracts/primitives'
import { trustedPredicate } from '../admission/sql.server'
import type { SqlMutation } from '../admission/ports'
import type { RequestContext } from '../authority/ports'
import type { EvidenceDependencies } from './ports'
import { STAGING_ENTITY, STAGING_FILES } from './staging.server'
import { files } from './shared.server'

/** Rebind an uploaded draft in the same admission that creates its record. */
export async function prepareStagedAttachment(deps: EvidenceDependencies, ctx: RequestContext, fileId: string, target: Ref, fieldId: string) {
  if (ctx.principal.kind !== 'human' || !ctx.principal.sessionId) return null
  const { db } = deps
  const available = trustedPredicate(`evidence_files.id=? AND evidence_files.app_id=? AND evidence_files.entity_id=?
    AND evidence_files.state='available' AND evidence_files.source_id IS NULL AND evidence_files.field_ids=?
    AND EXISTS(SELECT 1 FROM evidence_staging s WHERE s.id=evidence_files.record_id AND s.app_id=evidence_files.app_id
      AND s.owner_id=? AND s.lifecycle='active' AND s.purpose='source')
    AND NOT EXISTS(SELECT 1 FROM evidence_staging_files WHERE record_id=evidence_files.record_id AND value=evidence_files.id)
    AND NOT EXISTS(SELECT 1 FROM evidence_sources s JOIN evidence_source_versions v ON v.source_id=s.id,
      json_each(v.file_ids) f WHERE s.app_id=evidence_files.app_id AND s.entity_id=evidence_files.entity_id
      AND s.record_id=evidence_files.record_id AND f.value=evidence_files.id)`,
    [fileId, target.appId, STAGING_ENTITY, JSON.stringify([STAGING_FILES]), ctx.principal.id])
  const current = await db.prepare(`SELECT record_id, version FROM evidence_files WHERE ${available.sql}`)
    .bind(...available.values).first<{ record_id: string; version: number }>()
  if (!current) return null
  await deps.access.checkReference(ctx, { appId: target.appId, entityId: STAGING_ENTITY, recordId: current.record_id }, [STAGING_FILES], 'read')
  const where = trustedPredicate(`(${available.sql}) AND version=?`, [...available.values, current.version])
  const guard = trustedPredicate(`EXISTS(SELECT 1 FROM evidence_files WHERE ${where.sql})`, where.values)
  const mutation: SqlMutation = { kind: 'update', table: files, where, expectedRows: 1,
    set: { entity_id: target.entityId, record_id: target.recordId, field_ids: JSON.stringify([fieldId]),
      updated_at: ctx.now, version: current.version + 1 } }
  return { guard, mutation }
}
