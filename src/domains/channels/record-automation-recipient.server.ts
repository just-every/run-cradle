import type { SqlPredicate } from '../admission/ports'
import { AdmissionError } from '../admission/errors'
import { AuthorityError } from '../authority/errors'
import type { RequestContext } from '../authority/ports'
import type { EntityRegistry } from '../authority/scope.server'
import { automationRecipient } from '../automations/recipients.server'

export function isRecordAutomationNotice(kind:string,subjectType:string|null):subjectType is string {
 return kind==='record-automation'&&/^[0-9A-HJKMNP-TV-Z]{26}$/.test(subjectType??'')
}

/** A record automation notice carries the triggering record's app and table. */
export async function recordAutomationRecipientGuards(
 db:D1Database,entities:EntityRegistry|undefined,ctx:RequestContext,
 ref:Parameters<typeof automationRecipient>[3],
):Promise<SqlPredicate[]|null>{
 if(!entities)throw new AdmissionError('unconfigured','Record automation notification delivery needs the current record registry.')
 try {
  const recipient=await automationRecipient(db,entities,ctx,ref)
  return [recipient.guard]
 }catch(error){
  if(error instanceof AuthorityError&&error.code==='forbidden')return null
  throw error
 }
}
