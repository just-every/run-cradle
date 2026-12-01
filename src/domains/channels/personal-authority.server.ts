import { AdmissionError } from '../admission/errors'
import { and, trustedPredicate } from '../admission/sql.server'
import { principalGuards } from '../authority/guards.server'
import type { AuthorizationRequest, PolicyPort, RequestContext } from '../authority/ports'
import { CHANNEL_FIELDS } from './setup.server'
import { LAUNCH_APP_ID } from '../../apps/launch/contracts'

const savedNotify=(table:'n'|'notifications')=>`${table}.kind='record-automation' AND EXISTS(
 SELECT 1 FROM channel_notifications c WHERE c.notification_id=${table}.id
 AND length(c.subject_type)=26 AND c.subject_type NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*')`

/** A native collaborator can manage their own inbox without membership in Launch. */
async function standaloneGuards(db:D1Database,ctx:RequestContext){
 const principal=ctx.principal
 if(principal.kind!=='human'||!principal.humanId||!principal.baseSessionId||principal.credentialId)return null
 const guards=[...principalGuards(ctx),trustedPredicate(`EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)
  AND NOT EXISTS(SELECT 1 FROM authority_guests WHERE principal_id=?)
  AND NOT EXISTS(SELECT 1 FROM authority_memberships WHERE principal_id=? AND app_id=? AND state='active')
  AND (EXISTS(SELECT 1 FROM authority_memberships m JOIN manual_record_bases b ON b.id=m.app_id
   WHERE m.principal_id=? AND m.state='active')
   OR EXISTS(SELECT 1 FROM notifications n WHERE n.operator_id=? AND ${savedNotify('n')}))`,
  [principal.humanId,principal.id,principal.id,LAUNCH_APP_ID,principal.id,principal.humanId])]
 const current=and(...guards)
 return await db.prepare(`SELECT 1 WHERE ${current.sql}`).bind(...current.values).first()?guards:null
}

export async function personalNotificationScope(db:D1Database,policy:PolicyPort,ctx:RequestContext,entityId:string){
 const guards=await standaloneGuards(db,ctx)
 if(!guards)return policy.scope(ctx,{appId:LAUNCH_APP_ID,entityId,purpose:'read'})
 return {
  readableFieldIds:[CHANNEL_FIELDS.title,CHANNEL_FIELDS.body],
  rowPredicate:and(trustedPredicate(`operator_id=? AND ${savedNotify('notifications')}`,[ctx.principal.humanId!]),...guards),
 }
}

export async function authorizePersonalNotification(
 db:D1Database,policy:PolicyPort,ctx:RequestContext,request:AuthorizationRequest & {action:'preferences.update'|'notification.read'|'notification.read-all'},
){
 const guards=await standaloneGuards(db,ctx)
 if(!guards)return {permit:await policy.authorize(ctx,request),itemFilter:null}
 if(request.action==='notification.read'){
  const notificationId=request.expected[0]?.ref.recordId
  if(!notificationId)throw new AdmissionError('forbidden','An inbox item is required.')
  guards.push(trustedPredicate(`EXISTS(SELECT 1 FROM notifications n WHERE n.id=? AND n.operator_id=? AND ${savedNotify('n')})`,
   [notificationId,ctx.principal.humanId!]))
 }
 const permit={
  actor:{id:ctx.principal.id,kind:'human' as const},action:request.action,appId:LAUNCH_APP_ID,
  grantId:null,grantVersion:null,policyVersion:0,validUntil:ctx.principal.expiresAt,guards,
  reservationMutations:[],reservationIds:[],
 }
 return {permit,itemFilter:trustedPredicate(savedNotify('n'))}
}
