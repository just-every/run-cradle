import { AdmissionError } from '../../../admission/errors'
import { publicPreview, type StoredPreview } from '../../manual/release.server'
import type { BasePreview } from '../contracts'
import { canonical } from '../format'
import { loadReview } from '../storage-review.server'

/** Reuse completed work indefinitely. An expired or edited review may only
 * replace a still-prepared schema preview, under the write transaction's fence. */
export async function smartsheetReview(db:D1Database,id:string,principalId:string,now:string,input:BasePreview) {
 const schema=await db.prepare(`SELECT m.id,m.state,m.expires_at,m.detail_json
  FROM record_import_reviews r JOIN manual_record_previews m ON m.id=r.schema_preview_id
  AND m.owner_id=r.principal_id AND m.app_id=r.app_id WHERE r.id=? AND r.principal_id=?`)
  .bind(id,principalId).first<{id:string;state:string;expires_at:string;detail_json:string}>()
 if(!schema)return
 const {row,detail}=await loadReview(db,id,principalId)
 if(row.schema_preview_id!==schema.id)throw new AdmissionError('version_conflict','The review changed. Repeat the upload.')
 if(detail.source.bundle.artifacts[0]?.sha256!==input.source.bundle.artifacts[0]!.sha256)
  throw new AdmissionError('version_conflict','The retained review belongs to a different capture.')
 const changed=canonical(detail.options)!==canonical(input.options)
 if(schema.state==='prepared'&&(schema.expires_at<=now||changed))return {replace:row.schema_preview_id}
 if(changed)throw new AdmissionError('version_conflict','This Smartsheet export was already adopted with different import options.')
 return {replay:{reviewId:row.id,fingerprint:row.fingerprint,physicalFingerprint:row.physical_fingerprint,plannedAt:row.created_at,
  planSize:detail.planSize,schemaImpact:publicPreview(JSON.parse(schema.detail_json) as StoredPreview)}}
}
