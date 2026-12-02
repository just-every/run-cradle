import { canonicalJson, sha256 } from '../../../../vendor/base/modules/import-kit/src/d1/index'
import { AdmissionError } from '../../admission/errors'
import { and } from '../../admission/sql.server'
import type { SqlPredicate } from '../../admission/ports'
import type { BasePreview } from './contracts'
import { type ReviewRetention } from './review-retention'
import { canonicalHash } from './canonical-stream'
export type StoredReview={id:string;app_id:string;principal_id:string;fingerprint:string;physical_fingerprint:string;schema_fingerprint:string;schema_preview_id:string;detail_json:string;detail_hash:string;created_at:string}
function reviewHash(row:Omit<StoredReview,'detail_json'|'detail_hash'>,detailHash:string){return sha256(canonicalJson({detailHash,physicalFingerprint:row.physical_fingerprint,schemaFingerprint:row.schema_fingerprint,plannedAt:row.created_at,principalId:row.principal_id,appId:row.app_id,schemaPreviewId:row.schema_preview_id}))}
export async function retainReview(db:D1Database,row:Omit<StoredReview,'detail_json'|'detail_hash'>,retained:ReviewRetention,guards:readonly SqlPredicate[],replacePreview?:string){
 const hash=reviewHash(row,retained.detailHash),p=and(...guards),guard=()=>db.prepare(`INSERT INTO record_import_assertions(ok) SELECT CASE WHEN (${p.sql}) THEN 1 ELSE 0 END`).bind(...p.values)
 const replacement=replacePreview?[
  db.prepare(`INSERT INTO record_import_assertions(ok) SELECT EXISTS(
   SELECT 1 FROM record_import_reviews r JOIN manual_record_previews m ON m.id=r.schema_preview_id AND m.app_id=r.app_id
   WHERE r.id=? AND r.principal_id=? AND m.owner_id=r.principal_id AND m.id=? AND m.state='prepared'
   AND NOT EXISTS(SELECT 1 FROM manual_record_bases WHERE id=r.app_id)
   AND NOT EXISTS(SELECT 1 FROM ik_jobs WHERE destination=r.app_id AND operation_key=r.id))`)
   .bind(row.id,row.principal_id,replacePreview),
  db.prepare('DELETE FROM record_import_review_chunks WHERE review_id=?').bind(row.id),
  db.prepare('DELETE FROM record_import_reviews WHERE id=? AND principal_id=?').bind(row.id,row.principal_id),
  db.prepare("DELETE FROM manual_record_previews WHERE id=? AND owner_id=? AND state='prepared'").bind(replacePreview,row.principal_id),
 ]:[]
 await db.batch([guard(),...replacement,db.prepare('INSERT INTO record_import_reviews(id,app_id,principal_id,fingerprint,physical_fingerprint,schema_fingerprint,schema_preview_id,detail_json,detail_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(row.id,row.app_id,row.principal_id,row.fingerprint,row.physical_fingerprint,row.schema_fingerprint,row.schema_preview_id,retained.manifest,hash,row.created_at),...retained.statements.map(statement=>db.prepare(statement.sql).bind(row.id,statement.params[1])),guard(),db.prepare('DELETE FROM record_import_assertions')])
}
export async function loadReview(db:D1Database,id:string,principalId:string){
 const row=await db.prepare('SELECT * FROM record_import_reviews WHERE id=? AND principal_id=?').bind(id,principalId).first<StoredReview>();if(!row)throw new AdmissionError('not_found','Import review not found.')
 const manifest=JSON.parse(row.detail_json) as {chunks:number},chunks=(await db.prepare('SELECT ordinal,body FROM record_import_review_chunks WHERE review_id=? ORDER BY ordinal').bind(id).all<{ordinal:number;body:string}>()).results
 if(chunks.length!==manifest.chunks||chunks.some((c,i)=>c.ordinal!==i))throw new AdmissionError('version_conflict','Stored import review chunks changed.')
 const detail=JSON.parse(chunks.map(c=>c.body).join('')) as BasePreview
 if(reviewHash(row,canonicalHash(detail))!==row.detail_hash||detail.fingerprint!==row.fingerprint||detail.identities.appId!==row.app_id)throw new AdmissionError('version_conflict','Stored import review changed.')
 return {row,detail}
}
