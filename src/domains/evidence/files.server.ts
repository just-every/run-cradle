import {reserveFileWrite,finishFileWrite,releaseFileWrite} from '../lifecycle/file-writes.server';
import {visibleRead} from '../authority/read-visibility.server';
import {exists} from '../admission/sql.server';
import type { RequestContext } from '../authority/ports';
import type { EvidenceDependencies } from './ports';
import { uploadInput } from './validators';
import { storeFileBytes } from './file-bytes.server';
import { previewRange } from './file-preview.server';
import { previewKind } from './preview-media';
import { createUlid,hash,parse,files,insert,eq,and,EvidenceError } from './shared.server';
type Row={id:string;app_id:string;entity_id:string;record_id:string;field_ids:string;filename:string;media_type:string;bytes:number;sha256:string;object_key:string;state:string;version:number;created_at:string;updated_at:string;source_id:string|null;rejection:string|null};
export function createFileService(deps:EvidenceDependencies){const {db,bucket,access,policy,admission}=deps;
 async function row(ctx:RequestContext,id:string){const r=await db.prepare('SELECT * FROM evidence_files WHERE id=?').bind(id).first<Row>();if(!r)throw new EvidenceError('not_found','File not found',404);await visibleRead('File not found',()=>access.checkReference(ctx,{appId:r.app_id,entityId:r.entity_id,recordId:r.record_id},parse(r.field_ids),'read'));return r;}
 async function begin(ctx:RequestContext,input:unknown){const v=uploadInput.parse(input);const write=await access.prepareWrite(ctx,v.subject,v.fieldIds,'upload');const id=createUlid(),inputHash=await hash(JSON.stringify(v)),permit=await policy.authorize(ctx,{appId:v.subject.appId,action:'upload.begin',expected:[write.revision],fieldIds:v.fieldIds,cost:[],inputHash,commandId:v.commandId});return admission.commit(ctx,{commandId:v.commandId,appId:v.subject.appId,action:'upload.begin',canonicalInputHash:inputHash,permit,guards:write.guards,mutations:[insert(files,{id,app_id:v.subject.appId,entity_id:v.subject.entityId,record_id:v.subject.recordId,field_ids:JSON.stringify(v.fieldIds),filename:v.filename,media_type:v.mediaType,bytes:v.bytes,sha256:v.sha256,object_key:`private/${id}/${v.sha256}`,state:'uploading',source_id:null,rejection:null,version:1,created_at:ctx.now,updated_at:ctx.now})],audit:[],events:[],outbox:[],committedResult:{file:{id,version:1,createdAt:ctx.now,updatedAt:ctx.now,filename:v.filename,mediaType:v.mediaType,bytes:v.bytes,sha256:v.sha256,state:'uploading',sourceId:null,rejection:null},headers:{'Content-Type':v.mediaType},expiresAt:new Date(Date.parse(ctx.now)+900000).toISOString(),uploadUrl:`/api/v1/files/${id}/content`,method:'PUT',maximumBytes:v.bytes}});}
 async function upload(ctx:RequestContext,id:string,body:ReadableStream<Uint8Array>,contentType:string){const r=await row(ctx,id);if(Date.parse(ctx.now)>Date.parse(r.created_at)+900000)throw new EvidenceError('upload_rejected','Upload authorization expired',409);if(r.state!=='uploading'||contentType.split(';')[0]!==r.media_type)throw new EvidenceError('upload_rejected','Unexpected upload state or media type',409);
  const write=await access.prepareWrite(ctx,{appId:r.app_id,entityId:r.entity_id,recordId:r.record_id},parse(r.field_ids),'upload');const commandId=createUlid(),inputHash=await hash(JSON.stringify({id,sha256:r.sha256})),permit=await policy.authorize(ctx,{appId:r.app_id,action:'upload.complete',expected:[write.revision],fieldIds:parse(r.field_ids),cost:[],inputHash,commandId});
  const checking=await admission.commit(ctx,{commandId,appId:r.app_id,action:'upload.complete',canonicalInputHash:inputHash,permit,guards:write.guards,mutations:[{kind:'update',table:files,set:{state:'checking',version:r.version+1,updated_at:ctx.now},where:and(eq(files,'id',id),eq(files,'state','uploading'),eq(files,'version',r.version)),expectedRows:1}],audit:[],events:[],outbox:[],committedResult:{id,state:'checking'}});if(checking.result.state!=='committed')throw new EvidenceError('upload_rejected','Upload authority changed',409);
  const writeId=await reserveFileWrite(db,r.object_key,ctx.now);
  try{await storeFileBytes(bucket,r,body);const verified=await access.prepareWrite(ctx,{appId:r.app_id,entityId:r.entity_id,recordId:r.record_id},parse(r.field_ids),'upload'),verificationId=createUlid(),verificationHash=await hash(JSON.stringify({id,verified:true,sha256:r.sha256})),verificationPermit=await policy.authorize(ctx,{appId:r.app_id,action:'upload.complete',expected:[verified.revision],fieldIds:parse(r.field_ids),cost:[],inputHash:verificationHash,commandId:verificationId});const published=await admission.commit(ctx,{commandId:verificationId,appId:r.app_id,action:'upload.complete',canonicalInputHash:verificationHash,permit:verificationPermit,guards:verified.guards,mutations:[{kind:'update',table:files,set:{state:'available',version:r.version+2,updated_at:ctx.now},where:and(eq(files,'id',id),eq(files,'state','checking')),expectedRows:1},releaseFileWrite(writeId)],audit:[],events:[],outbox:[],committedResult:{id,state:'available'}});if(published.result.state!=='committed')throw new EvidenceError('upload_rejected','Upload authority changed',409);return{id,state:'available'};
  }catch(error){await bucket.delete(r.object_key);await db.prepare("UPDATE evidence_files SET state='rejected',rejection='Upload validation failed',version=version+1,updated_at=? WHERE id=? AND state='checking'").bind(ctx.now,id).run();await finishFileWrite(db,writeId);throw error;}
 }
 async function readContent(ctx:RequestContext,id:string,preview?:Headers){
  const r=await row(ctx,id);
  if(r.state!=='available')throw new EvidenceError('not_found','File is not available',404);
  if(preview&&!previewKind(r.media_type))throw new EvidenceError('not_found','Preview is not available',404);
  const headers=new Headers({
   'Content-Type':r.media_type,
   'Content-Disposition':preview?'inline':`attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
   'Cache-Control':'private, no-store',
   'X-Content-Type-Options':'nosniff',
   'Content-Security-Policy':"sandbox; default-src 'none'",
  });
  const range=preview&&!preview.has('If-Range')?previewRange(preview.get('Range'),r.bytes):undefined;
  if(preview){
   headers.set('Accept-Ranges','bytes');
   headers.set('Content-Security-Policy',"sandbox; default-src 'none'; frame-ancestors 'none'");
   headers.set('Cross-Origin-Resource-Policy','same-origin');
  }
  if(range==='unsatisfiable'){
   headers.set('Content-Range',`bytes */${r.bytes}`);
   return new Response(null,{status:416,headers});
  }
  const object=await bucket.get(r.object_key,range?{range}:undefined);
  if(!object)throw new EvidenceError('internal','Stored file is missing',503);
  headers.set('Content-Length',String(range?.length??r.bytes));
  if(range)headers.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${r.bytes}`);
  return new Response(object.body,{status:range?206:200,headers});
 }
 async function complete(ctx:RequestContext,input:{commandId:string;fileId:string;sha256:string}){const r=await row(ctx,input.fileId);if(r.state!=='available'||r.sha256!==input.sha256)throw new EvidenceError('upload_rejected','Upload is not verified',409);const stored=await bucket.head(r.object_key);if(!stored||stored.size!==r.bytes)throw new EvidenceError('upload_rejected','File bytes are unavailable',409);const write=await access.prepareWrite(ctx,{appId:r.app_id,entityId:r.entity_id,recordId:r.record_id},parse(r.field_ids),'upload');const inputHash=await hash(JSON.stringify(input)),permit=await policy.authorize(ctx,{appId:r.app_id,action:'upload.complete',expected:[write.revision],fieldIds:parse(r.field_ids),cost:[],inputHash,commandId:input.commandId});return admission.commit(ctx,{commandId:input.commandId,appId:r.app_id,action:'upload.complete',canonicalInputHash:inputHash,permit,guards:[...write.guards,exists(files,and(eq(files,'id',r.id),eq(files,'version',r.version),eq(files,'state','available')))],mutations:[],audit:[],events:[],outbox:[],committedResult:{id:r.id,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at,filename:r.filename,mediaType:r.media_type,bytes:r.bytes,sha256:r.sha256,state:r.state,sourceId:r.source_id,rejection:r.rejection}});}
 return{begin,upload,row,complete,download:(ctx:RequestContext,id:string)=>readContent(ctx,id),preview:(ctx:RequestContext,id:string,headers:Headers)=>readContent(ctx,id,headers),async metadata(ctx:RequestContext,id:string){const r=await row(ctx,id);return{id:r.id,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at,filename:r.filename,mediaType:r.media_type,bytes:r.bytes,sha256:r.sha256,state:r.state,sourceId:r.source_id,rejection:r.rejection};}};
}
