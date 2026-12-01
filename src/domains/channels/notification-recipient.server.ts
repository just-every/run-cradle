import type { SqlPredicate } from '../admission/ports'
import { AdmissionError } from '../admission/errors'
import { AuthorityError } from '../authority/errors'
import type { RequestContext } from '../authority/ports'
import type { EntityRegistry } from '../authority/scope.server'
import { automationRecipient } from '../automations/recipients.server'
import { commentRecipientGuards } from './comment-recipient.server'
import { legacyRecipientGuards } from './recipient.server'
import type { NotificationKind } from './ports'

export function isRecordAutomationNotice(kind:string,subjectType:string|null):subjectType is string {
 return kind==='record-automation'&&/^[0-9A-HJKMNP-TV-Z]{26}$/.test(subjectType??'')
}

type Notice={
 id:string;app_id:string;subject_type:string;subject_id:string;event_kind:NotificationKind;campaign_id:string|null
}

/** A durable notice is still addressed to a reader of its own source. */
export async function notificationRecipientGuards(
 db:D1Database,entities:EntityRegistry|undefined,ctx:RequestContext,notice:Notice,operatorId:string,
):Promise<SqlPredicate[]|null>{
 const {id,app_id:appId,subject_type:entityId,subject_id:recordId,event_kind:kind,campaign_id:campaignId}=notice
 try{
  if(kind==='comment-mentioned'&&/^[0-9A-HJKMNP-TV-Z]{26}$/.test(entityId)){
   return await commentRecipientGuards(db,entities,ctx,{notificationId:id,appId,entityId,recordId,operatorId})
  }
  if(isRecordAutomationNotice(kind,entityId)){
   if(!entities)throw new AdmissionError('unconfigured','Record automation notification delivery needs the current record registry.')
   const recipient=await automationRecipient(db,entities,ctx,{appId,entityId,recordId,operatorId})
   return [recipient.guard]
  }
  return await legacyRecipientGuards(db,{kind,operatorId,campaignId,subjectType:entityId,subjectId:recordId,eventId:id},ctx.now)
 }catch(error){
  if((error instanceof AuthorityError||error instanceof AdmissionError)&&error.code==='forbidden')return null
  throw error
 }
}
