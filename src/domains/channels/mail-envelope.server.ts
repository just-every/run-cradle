import { AdmissionError } from '../admission/errors'
import { trustedPredicate } from '../admission/sql.server'
import type { RequestContext } from '../authority/ports'
import type { EntityRegistry } from '../authority/scope.server'
import { LAUNCH_APP_ID } from '../../apps/launch/contracts'
import type { DeliveryRow } from './delivery.server'
import { notificationKinds, type NotificationKind, type ChannelEffects } from './ports'
import { isRecordAutomationNotice,notificationRecipientGuards } from './notification-recipient.server'

export type NotificationEnvelope={
 rows:DeliveryRow[];operatorId:string;to:string;subject:string;text:string;guards:ChannelEffects['guards']
}

const denied=():never=>{throw new AdmissionError('forbidden','Notification email authority does not match the durable event, recipient or content')}

export async function notificationEnvelope(
 db:D1Database,entities:EntityRegistry|undefined,ctx:RequestContext,deliveryId:string,now:number,
):Promise<NotificationEnvelope>{
 const first=await db.prepare("SELECT * FROM channel_deliveries WHERE id=? AND state IN ('queued','held') AND run_id IS NULL AND due_at<=?").bind(deliveryId,now).first<DeliveryRow>()
 if(!first)return denied()
 const candidates=first.state==='held'
  ?(await db.prepare("SELECT * FROM channel_deliveries WHERE operator_id=? AND state='held' AND run_id IS NULL AND due_at<=? ORDER BY created_at,id").bind(first.operator_id,now).all<DeliveryRow>()).results
  :[first]
 const recipient=await db.prepare('SELECT email FROM operators WHERE id=? AND active=1').bind(first.operator_id).first<{email:string}>()
 if(!recipient)return denied()

 const rows:DeliveryRow[]=[],body:string[]=[],guards:ChannelEffects['guards']=[]
 const current={...ctx,now:new Date(now).toISOString()}
 for(const row of candidates){
  const notice=await db.prepare(`SELECT n.id,n.title,n.body,n.version,n.subject_id,c.app_id,c.event_kind,c.subject_type,c.campaign_id
   FROM notifications n JOIN channel_notifications c ON c.notification_id=n.id
   WHERE n.id=? AND n.operator_id=? AND n.unavailable=0 AND c.event_kind=?
   AND (c.campaign_id IS NULL OR EXISTS(SELECT 1 FROM campaigns WHERE id=c.campaign_id AND archived_at IS NULL))
   AND EXISTS(SELECT 1 FROM channel_events e WHERE e.notification_id=n.id AND e.operator_id=n.operator_id)`)
   .bind(row.notification_id,row.operator_id,row.kind).first<{
    id:string;title:string;body:string;version:number;subject_id:string;app_id:string;event_kind:NotificationKind;subject_type:string;campaign_id:string|null
   }>()
  if(!notice||!notificationKinds.includes(notice.event_kind))continue
  const native=isRecordAutomationNotice(notice.event_kind,notice.subject_type)
  if(!native&&notice.app_id!==LAUNCH_APP_ID&&notice.event_kind!=='comment-mentioned')continue
  // Loss of access to one subject must not suppress the other notices in the group.
  const access=await notificationRecipientGuards(db,entities,current,notice,row.operator_id)
  if(!access)continue
  guards.push(...access)
  rows.push(row)
  body.push(`${notice.title}\n${notice.body}`)
  guards.push(trustedPredicate('EXISTS(SELECT 1 FROM notifications WHERE id=? AND version=? AND unavailable=0)',[row.notification_id,notice.version]))
 }
 if(!rows.some(row=>row.id===deliveryId))return denied()
 return {rows,operatorId:first.operator_id,to:recipient.email,
  subject:rows.length===1?body[0]!.split('\n')[0]!:'Your Cradle notifications',text:body.join('\n\n'),guards}
}
