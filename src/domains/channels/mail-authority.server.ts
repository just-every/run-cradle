import {createUlid} from '../../core/shared/ids'
import {notificationSendGuards} from './send-guards.server'
import {assignmentRecipientGuards,AssignmentMailUnavailable} from './record-assignment.server'
import type { RequestContext,AuthorityPermit } from '../authority/ports'
import type { EffectRequest } from '../execution/contracts'
import type {AdmissionPlan} from '../admission/ports'
import {deliveries} from './tables.server'
import type { ChannelEffects } from './ports'
import type { DeliveryRow,MailEnvelope } from './delivery.server'
import { trustedPredicate,registerTable } from '../admission/sql.server'
import { canonicalHash } from '../admission/canonical'
import { AdmissionError } from '../admission/errors'
import type {EntityRegistry} from '../authority/scope.server'
export const NOTIFICATION_PRINCIPAL='00000000000000000000001200'
export const NOTIFICATION_APP='00000000000000000000000700'
const batches=registerTable('channel_mail_batches',['id','delivery_ids_json','operator_id','input_hash','connection_id','connection_version','created_at','deadline'])
const denied=():never=>{throw new AdmissionError('forbidden','Notification email authority does not match the durable event, recipient or content')}
export function createNotificationMailAuthority(db:D1Database,entities?:EntityRegistry){
 async function context(deliveryId:string):Promise<RequestContext>{const row=await db.prepare('SELECT id FROM channel_deliveries WHERE id=?').bind(deliveryId).first();if(!row)return denied();const a=await db.prepare('SELECT epoch FROM channel_mail_authority WHERE id=? AND active=1').bind(NOTIFICATION_PRINCIPAL).first<{epoch:number}>();if(!a)return denied();const now=Date.now();return {principal:{id:NOTIFICATION_PRINCIPAL,kind:'system',humanId:null,sessionId:null,credentialId:deliveryId,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString(),authenticationEpoch:a.epoch},requestId:deliveryId,now:new Date(now).toISOString(),ingress:'schedule'}}
 async function envelope(ctx:RequestContext,deliveryId:string,now=Date.parse(ctx.now)){
  const first=await db.prepare('SELECT * FROM channel_deliveries WHERE id=?').bind(deliveryId).first<DeliveryRow>()
  if(!first||!['queued','held'].includes(first.state)||first.due_at>now||first.run_id!==null)return denied()
  const candidates=first.state==='held'?(await db.prepare("SELECT * FROM channel_deliveries WHERE operator_id=? AND state='held' AND run_id IS NULL AND due_at<=? ORDER BY created_at,id")
   .bind(first.operator_id,now).all<DeliveryRow>()).results:[first]
  if(!candidates.some(row=>row.id===deliveryId))return denied()
  const o=await db.prepare('SELECT email FROM operators WHERE id=? AND active=1').bind(first.operator_id).first<{email:string}>()
  if(!o)return denied()
  const rows:DeliveryRow[]=[],body:string[]=[],guards:ChannelEffects['guards']=[]
  const current={...ctx,now:new Date(now).toISOString()}
  for(const d of candidates){
   const n=await db.prepare('SELECT n.id,n.title,n.body,n.version,n.subject_id,c.app_id,c.subject_type,c.event_kind FROM notifications n JOIN channel_notifications c ON c.notification_id=n.id WHERE n.id=? AND n.operator_id=? AND n.unavailable=0 AND EXISTS(SELECT 1 FROM channel_events e WHERE e.notification_id=n.id AND e.operator_id=n.operator_id)')
    .bind(d.notification_id,d.operator_id).first<{id:string;title:string;body:string;version:number;subject_id:string;app_id:string;subject_type:string;event_kind:string}>()
   if(d.kind==='record-assigned'){
    try{
     if(!n||n.event_kind!==d.kind)throw new AssignmentMailUnavailable()
     await assignmentRecipientGuards(db,entities,current,{ref:{appId:n.app_id,entityId:n.subject_type,recordId:n.subject_id},
      notificationId:n.id,operatorId:d.operator_id,notificationVersion:n.version})
    }catch(error){
     // The due scan handles an unavailable assignment on its own turn.
     if(d.id===deliveryId||!(error instanceof AssignmentMailUnavailable))throw error
     continue
    }
   }
   if(!n||n.app_id!==NOTIFICATION_APP&&!['comment-mentioned','record-assigned'].includes(n.event_kind))return denied()
   rows.push(d)
   body.push(`${n.title}\n${n.body}`)
   guards.push(trustedPredicate('EXISTS(SELECT 1 FROM notifications WHERE id=? AND version=? AND unavailable=0)',[d.notification_id,n.version]))
  }
  return {rows,operatorId:first.operator_id,to:o.email,subject:rows.length===1?body[0]!.split('\n')[0]!:'Your Cradle notifications',text:body.join('\n\n'),guards}
 }
 async function authorize(ctx:RequestContext,r:EffectRequest,mode:'dispatch'|'reconcile'|'read'|'cancel'):Promise<AuthorityPermit>{const deliveryId=r.trigger.startsWith('notification:')?r.trigger.slice(13):'';if(ctx.principal.id!==NOTIFICATION_PRINCIPAL||ctx.principal.kind!=='system'||ctx.principal.credentialId!==deliveryId||r.action!=='notification.email.send'||r.appId!==NOTIFICATION_APP||r.provider!=='resend'||r.grantId!==null||r.cost.length)return denied();const now=Date.now(),hash=await canonicalHash(r.input),batch=await db.prepare('SELECT * FROM channel_mail_batches WHERE id=?').bind(deliveryId).first<{delivery_ids_json:string;operator_id:string;input_hash:string;connection_id:string;connection_version:number;deadline:number}>(),guards=[trustedPredicate('EXISTS(SELECT 1 FROM channel_mail_authority WHERE id=? AND active=1 AND epoch=?)',[NOTIFICATION_PRINCIPAL,ctx.principal.authenticationEpoch])];
  let ids:string[],operatorId:string
  if(batch){if((r.input!==null&&batch.input_hash!==hash)||mode==='dispatch'&&r.input===null||batch.connection_id!==r.connectionId||batch.connection_version!==r.connectionVersion||mode==='dispatch'&&batch.deadline!==Date.parse(r.deadline))return denied();ids=JSON.parse(batch.delivery_ids_json);operatorId=batch.operator_id;guards.push(trustedPredicate('EXISTS(SELECT 1 FROM channel_mail_batches WHERE id=? AND input_hash=?)',[deliveryId,batch.input_hash]))}
  else {if(mode!=='dispatch')return denied();const expected=await envelope(ctx,deliveryId,now),input=r.input as unknown as MailEnvelope;if(input.to!==expected.to||input.subject!==expected.subject||input.text!==expected.text||input.expiresAt!==null)return denied();ids=expected.rows.map(d=>d.id);operatorId=expected.operatorId;guards.push(...expected.guards)}
  if(mode==='dispatch'){
   if(Date.parse(r.deadline)<=now||Date.parse(ctx.principal.expiresAt)<=now)return denied();const input=r.input as unknown as MailEnvelope
   guards.push(trustedPredicate("EXISTS(SELECT 1 FROM provider_connections WHERE id=? AND version=? AND adapter_id='resend' AND account_id=? AND state='connected' AND revoked_at IS NULL)",[r.connectionId,r.connectionVersion,input.from]),...await notificationSendGuards(db,ctx,ids,operatorId,input,now,entities))
  }
  for(const g of guards)if(!await db.prepare(`SELECT 1 WHERE ${g.sql}`).bind(...g.values).first())return denied()
  return {actor:{id:NOTIFICATION_PRINCIPAL,kind:'system'},action:mode==='dispatch'?r.action:`execution.${mode}`,appId:NOTIFICATION_APP,grantId:null,grantVersion:null,policyVersion:1,validUntil:new Date(now+60000).toISOString(),guards,reservationMutations:[],reservationIds:[]}
 }
 async function authorizeLocal(ctx:RequestContext,deliveryId:string,from:string){
  const now=Date.parse(ctx.now)
  if(ctx.principal.id!==NOTIFICATION_PRINCIPAL||ctx.principal.kind!=='system'||ctx.principal.credentialId!==deliveryId||Date.parse(ctx.principal.expiresAt)<=now)return denied()
  const expected=await envelope(ctx,deliveryId),input={from,to:expected.to,subject:expected.subject,text:expected.text,expiresAt:null}
  const guards=[trustedPredicate('EXISTS(SELECT 1 FROM channel_mail_authority WHERE id=? AND active=1 AND epoch=?)',[NOTIFICATION_PRINCIPAL,ctx.principal.authenticationEpoch]),...expected.guards,...await notificationSendGuards(db,ctx,expected.rows.map(row=>row.id),expected.operatorId,input,now,entities)]
  for(const g of guards)if(!await db.prepare(`SELECT 1 WHERE ${g.sql}`).bind(...g.values).first())return denied()
  const permit:AuthorityPermit={actor:{id:NOTIFICATION_PRINCIPAL,kind:'system'},action:'notification.email.send',appId:NOTIFICATION_APP,grantId:null,grantVersion:null,policyVersion:1,validUntil:ctx.principal.expiresAt,guards,reservationMutations:[],reservationIds:[]}
  return {envelope:expected,permit}
 }
 async function prepareBatch(ctx:RequestContext,r:EffectRequest,deliveryIds:string[]):Promise<ChannelEffects>{await authorize(ctx,r,'dispatch');const id=r.trigger.slice(13),expected=await envelope(ctx,id,Date.now());if(JSON.stringify(deliveryIds)!==JSON.stringify(expected.rows.map(d=>d.id)))return denied();const old=await db.prepare('SELECT id FROM channel_mail_batches WHERE id=?').bind(id).first();if(old)return {guards:[],mutations:[]};return {guards:[...expected.guards,trustedPredicate('NOT EXISTS(SELECT 1 FROM channel_mail_batches WHERE id=?)',[id])],mutations:[{kind:'insert',table:batches,row:{id,delivery_ids_json:JSON.stringify(deliveryIds),operator_id:expected.operatorId,input_hash:await canonicalHash(r.input),connection_id:r.connectionId,connection_version:r.connectionVersion,created_at:Date.parse(ctx.now),deadline:Date.parse(r.deadline)}}]}}
 async function prepareFailure(ctx:RequestContext,deliveryId:string):Promise<AdmissionPlan<{deliveryId:string;state:string}>>{if(ctx.principal.id!==NOTIFICATION_PRINCIPAL||ctx.principal.credentialId!==deliveryId||ctx.principal.kind!=='system')return denied();const d=await db.prepare("SELECT version FROM channel_deliveries WHERE id=? AND run_id IS NULL AND state IN ('queued','held')").bind(deliveryId).first<{version:number}>();if(!d)return denied();const guards=[trustedPredicate('EXISTS(SELECT 1 FROM channel_mail_authority WHERE id=? AND epoch=? AND active=1)',[NOTIFICATION_PRINCIPAL,ctx.principal.authenticationEpoch])],action='notification.delivery.failed';return {commandId:createUlid(),action,appId:NOTIFICATION_APP,canonicalInputHash:await canonicalHash({deliveryId,version:d.version}),permit:{actor:{id:NOTIFICATION_PRINCIPAL,kind:'system'},action,appId:NOTIFICATION_APP,grantId:null,grantVersion:null,policyVersion:1,validUntil:ctx.principal.expiresAt,guards,reservationMutations:[],reservationIds:[]},guards:[],mutations:[{kind:'update',table:deliveries,set:{state:'failed',error_code:'delivery_preparation_failed',error_message:'Mail preparation failed. Check the configured sender and current recipient authority.',version:d.version+1,updated_at:Date.parse(ctx.now)},where:trustedPredicate("id=? AND version=? AND run_id IS NULL AND state IN ('queued','held')",[deliveryId,d.version]),expectedRows:1}],audit:[{action,subject:null,changes:[],sourceIds:[],personalContentRefs:[]}],events:[],outbox:[],committedResult:{deliveryId,state:'failed'}}}
 return {context,authorize,authorizeLocal,prepareBatch,envelope,prepareFailure}
}
