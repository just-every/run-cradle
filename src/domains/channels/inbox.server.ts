import { watchInboxGuard, watchNoticeRows } from './watch-inbox.server'
import { isWatchNotice, projectWatchNotice } from './watch-projection.server'
import type { EntityRegistry } from '../authority/scope.server'
import {assignmentInboxAccess} from './assignment-inbox.server'
import {recordAssignmentContent} from './record-assignment.server'
import {automationRunLink} from '../automations/failure-details'
import {launchInboxSubject} from './inbox-subject.server'
import {legacyRecipientGuards} from './recipient.server'
import {CHANNEL_ENTITIES,CHANNEL_FIELDS} from './setup.server'
import type { AuthorityPermit,PolicyPort,RequestContext } from '../authority/ports'
import type { AdmissionPlan,SqlMutation,SqlPredicate } from '../admission/ports'
import { and, or, trustedPredicate } from '../admission/sql.server'
import { canonicalHash } from '../admission/canonical'
import { AdmissionError } from '../admission/errors'
import { createUlid } from '../../core/shared/ids'
import { reads } from './tables.server'
import { CHANNEL_APP } from './settings.server'
import type { ChannelNotification, WatchChange } from './contracts'
export function createChannelInbox(db:D1Database,policy:PolicyPort,access?:(ctx:RequestContext,ref:{appId:string;subjectId:string|null;subjectType:string|null;fieldIds?:string[]})=>Promise<false|{title:string|null}>,entities?:EntityRegistry){
 const owner=(ctx:RequestContext)=>{if(ctx.principal.kind!=='human'||!ctx.principal.humanId)throw new AdmissionError('forbidden','Notification inbox belongs to a human operator');return ctx.principal.humanId}
 // A progress notice's own retained starter keeps its generic outcome beside an
 // unavailable subject. Progress text is built only from fixed literals, so it
 // names no subject, destination, record value, error or link, and grants nothing.
 async function starterOutcome(ctx:RequestContext,row:{subject_type:string|null;subject_id:string|null;title:string;body:string}){
  const job=row.subject_type==='warehouse-export'?'SELECT 1 FROM warehouse_exports WHERE id=? AND owner_id=?':row.subject_type==='base-import'?'SELECT 1 FROM ik_jobs WHERE id=? AND principal_id=?':null
  const name=row.subject_type==='warehouse-export'?'Export':'Import'
  const outcome=row.title===`${name} completed`?'has finished':row.title===`${name} needs attention`?'did not finish':null
  return job&&outcome&&row.subject_id&&await db.prepare(job).bind(row.subject_id,ctx.principal.id).first()?{title:row.title,body:`The ${name.toLowerCase()} you started ${outcome}. It is no longer available to you.`}:undefined
 }
 // A record-thread mention's subject is its record (subject_type is the table id).
 // NOTIFY-005: it links only while that record is readable, its Launch campaign
 // is not archived and a comment it was sent for is not deleted.
 const recordAssignment=(row:{kind:string})=>row.kind==='record-assigned'
 const recordMention=(row:{kind:string;subject_type:string|null})=>row.kind==='comment-mentioned'&&/^[0-9A-HJKMNP-TV-Z]{26}$/.test(row.subject_type??'')
 async function currentMention(operatorId:string,row:{id:string;app_id:string|null;subject_type:string|null;subject_id:string|null;campaign_id:string|null}){
  if(row.campaign_id&&!await db.prepare('SELECT 1 FROM campaigns WHERE id=? AND archived_at IS NULL').bind(row.campaign_id).first())return false
  return !!await db.prepare('SELECT 1 FROM channel_events e JOIN evidence_comments c ON c.id=e.event_id WHERE e.notification_id=? AND e.operator_id=? AND c.app_id=? AND c.entity_id=? AND c.record_id=? AND c.deleted_at IS NULL LIMIT 1').bind(row.id,operatorId,row.app_id,row.subject_type,row.subject_id).first()
 }
 // A record mention's stored body is its mail text, with the record link. The inbox
 // never shows it: a current mention names its record in words beside the row's own
 // Related record link; an unavailable one, here or withdrawn, reads neutrally (NOTIFY-005).
 const mentionWords=(title:string|null)=>`Open ${title??'the record'} to read the comment.`
 async function personalInbox(ctx:RequestContext){
  const watch=await watchInboxGuard(db,ctx)
  const assignment=await assignmentInboxAccess(db,ctx)
  const scopes=[
   ...(watch?[and(watch,trustedPredicate(watchNoticeRows))]:[]),
   ...(assignment?[assignment.rowPredicate]:[]),
  ]
  if(!scopes.length)return null
  return {rowPredicate:or(...scopes),guards:[...(watch?[watch]:[]),...assignment?.guards??[]]}
 }
 async function inboxRows(ctx:RequestContext){
  try{
   const scope=await policy.scope(ctx,{appId:CHANNEL_APP,entityId:CHANNEL_ENTITIES.notification,purpose:'read'})
   if([CHANNEL_FIELDS.title,CHANNEL_FIELDS.body].every(field=>scope.readableFieldIds.includes(field)))return scope.rowPredicate
  }catch(error){
   if(!(error instanceof Error&&'code'in error&&error.code==='forbidden'))throw error
  }
  const personal=await personalInbox(ctx)
  if(!personal)throw new AdmissionError('forbidden','Notification content is not readable')
  return personal.rowPredicate
 }
 async function list(ctx:RequestContext,limit=200,before?:{at:number;id:string}){
  const id=owner(ctx),rows=await inboxRows(ctx)
  limit=Math.max(1,Math.min(200,limit))
  const args:(number|string|null|Uint8Array)[]=[id,...rows.values]
  let cursor=''
  if(before){cursor=' AND (n.created_at<? OR (n.created_at=? AND n.id<?))';args.push(before.at,before.at,before.id)}
  args.push(limit+1)
  const result=await db.prepare(`SELECT n.*,r.read_at,c.subject_type,c.app_id,c.campaign_id,c.failure,d.state AS delivery_state FROM notifications n LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.operator_id=n.operator_id LEFT JOIN channel_notifications c ON c.notification_id=n.id LEFT JOIN channel_deliveries d ON d.notification_id=n.id WHERE n.operator_id=? AND n.id IN (SELECT id FROM notifications WHERE ${rows.sql}) ${cursor} ORDER BY n.created_at DESC,n.id DESC LIMIT ?`).bind(...args).all<{id:string;version:number;kind:string;title:string;body:string;created_at:number;updated_at:number;read_at:number|null;app_id:string|null;campaign_id:string|null;subject_type:string|null;subject_id:string|null;unavailable:number;failure:string|null;delivery_state:string|null;href?:string;changes?:WatchChange[];outcome?:{title:string;body:string}}>()
  for(const row of result.results){
   if(recordAssignment(row)){
    const ref=row.app_id&&row.subject_type&&row.subject_id?{appId:row.app_id,entityId:row.subject_type,recordId:row.subject_id}:null
    const content=!row.unavailable&&ref?await recordAssignmentContent(db,ref,row.id,id,row.version):null
    if(content&&ref&&await access?.(ctx,{appId:ref.appId,subjectId:ref.recordId,subjectType:ref.entityId,fieldIds:content.fieldIds})){
     row.body=row.body.split('\n\n',1)[0]!
     row.href=`/app/records/${ref.appId}/${ref.entityId}/${ref.recordId}`
    }else{
     row.unavailable=1;row.title='Notification unavailable';row.body='';row.subject_id=null;row.subject_type=null;row.failure=null
    }
    continue
   }
   if(isWatchNotice(row.kind)){
    const projection = !row.unavailable && entities && await projectWatchNotice(db,policy,entities,ctx,row.id,id,row.kind)
    if(!projection){row.unavailable=1;row.title='Notification unavailable';row.body='';row.subject_id=null;row.failure=null}
    else if(row.kind==='record-watch-digest'){row.changes=projection.items;row.subject_id=null}
    else {row.href=projection.items[0]!.href;row.body=projection.items[0]!.action+'.'}
    continue
   }
   if(row.unavailable){if(recordMention(row)){row.title='Notification unavailable';row.body=''}continue}let readable=true;if(row.app_id&&(row.app_id!==CHANNEL_APP||recordMention(row))){const subject=access?await access(ctx,{appId:row.app_id,subjectId:row.subject_id,subjectType:row.subject_type}):false;readable=!!subject&&(!recordMention(row)||await currentMention(id,row));if(readable&&subject&&recordMention(row))row.body=mentionWords(subject.title)}else if(row.app_id){const guards=await legacyRecipientGuards(db,{kind:row.kind as import('./ports').NotificationKind,operatorId:id,campaignId:row.campaign_id,subjectType:row.subject_type??undefined,subjectId:row.subject_id??'',eventId:row.id},ctx.now);readable=guards!==null;if(readable&&row.campaign_id)readable=!!await db.prepare('SELECT 1 FROM campaigns WHERE id=? AND archived_at IS NULL').bind(row.campaign_id).first()}if(readable&&row.app_id===CHANNEL_APP&&!recordMention(row)){const href=await launchInboxSubject(db,row,ctx,policy);readable=href!==null;if(href)row.href=href}if(!readable){if(row.kind==='progress')row.outcome=await starterOutcome(ctx,row);row.unavailable=1;row.title='Notification unavailable';row.body='';row.subject_id=null;row.failure=null}}
  for(const row of result.results)if(!row.unavailable&&row.app_id&&row.subject_type==='automation-run'){const run=await db.prepare('SELECT automation_id FROM automation_runs WHERE id=?').bind(row.subject_id).first<{automation_id:string}>();if(run)row.href=automationRunLink(row.app_id,run.automation_id,row.subject_id!)}
  // Content was projected for this recipient at creation. Never enrich from another app's raw records;
  // a record mention's words name its record only through this reader's current read authority.
  const items:ChannelNotification[]=result.results.slice(0,limit).map(r=>({id:r.id,version:r.version,kind:r.kind,title:r.title,body:r.body,createdAt:new Date(r.created_at).toISOString(),updatedAt:new Date(r.updated_at).toISOString(),readAt:r.read_at===null?null:new Date(r.read_at).toISOString(),subject:{kind:r.subject_type??r.kind.split('.')[0]!,id:r.unavailable?null:r.subject_id,label:r.unavailable?'Unavailable':r.changes?'Watched changes':r.subject_type==='automation-run'?'Run history':'Related record',available:!r.unavailable&&(!!r.subject_id||!!r.changes?.length),...(!r.unavailable&&r.href?{href:r.href}:{}),...(!r.unavailable&&r.subject_id&&r.subject_type&&r.app_id&&(r.app_id!==CHANNEL_APP||recordMention(r))&&!r.href?{href:`/app/records/${encodeURIComponent(r.app_id)}/${encodeURIComponent(r.subject_type)}/${encodeURIComponent(r.subject_id)}`}:{})},deliveryState:r.delivery_state,failure:r.failure,...(r.changes?{changes:r.changes}:{}),...(r.outcome?{outcome:r.outcome}:{})}))
  const count=await db.prepare(`SELECT count(*) AS total,sum(CASE WHEN r.id IS NULL THEN 1 ELSE 0 END) AS unread FROM notifications n LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.operator_id=n.operator_id WHERE n.operator_id=? AND n.id IN (SELECT id FROM notifications WHERE ${rows.sql})`).bind(id,...rows.values).first<{total:number;unread:number|null}>();const last=result.results[limit-1];return {items,unreadCount:count?.unread??0,total:{kind:(count?.total??0)>10000?'at_least' as const:'exact' as const,value:Math.min(count?.total??0,10000)},nextCursor:result.results.length>limit&&last?JSON.stringify({at:last.created_at,id:last.id}):null,evaluatedAt:ctx.now}
 }
 async function prepareRead(ctx:RequestContext,commandId:string,input:{notificationId?:string;through?:string}):Promise<AdmissionPlan<{unreadCount:number}>>{
  const id=owner(ctx),action=input.notificationId?'notification.read':'notification.read-all',hash=await canonicalHash(input)
  const through=input.through?Date.parse(input.through):Date.parse(ctx.now)
  if(!Number.isFinite(through))throw new AdmissionError('validation','Read cutoff must be an instant')
  const target=input.notificationId
   ?await db.prepare('SELECT version FROM notifications WHERE id=? AND operator_id=?').bind(input.notificationId,id).first<{version:number}>()
   :await db.prepare('SELECT version FROM operators WHERE id=?').bind(id).first<{version:number}>()
  let permit:AuthorityPermit, filter=trustedPredicate('1')
  try{
   permit=await policy.authorize(ctx,{appId:CHANNEL_APP,action,expected:[{ref:{appId:CHANNEL_APP,entityId:input.notificationId?CHANNEL_ENTITIES.notification:CHANNEL_ENTITIES.personal,recordId:input.notificationId??id},version:target?.version??0}],cost:[],inputHash:hash,commandId})
  }catch(error){
   if(!(error instanceof Error&&'code'in error&&error.code==='forbidden'))throw error
   const personal=await personalInbox(ctx)
   if(!personal)throw error
   filter=personal.rowPredicate
   permit={actor:{id:ctx.principal.id,kind:'human'},action,appId:CHANNEL_APP,policyVersion:0,grantId:null,grantVersion:null,
    validUntil:ctx.principal.expiresAt,guards:personal.guards,reservationMutations:[],reservationIds:[]}
  }
  if(input.notificationId&&!await db.prepare(`SELECT id FROM notifications WHERE id=? AND operator_id=? AND (${filter.sql})`).bind(input.notificationId,id,...filter.values).first())
   throw new AdmissionError('not_found','Notification not found')
  const selected=await db.prepare(`SELECT n.id FROM notifications n WHERE n.operator_id=? AND ${input.notificationId?'n.id=?':'n.created_at<=?'} AND (${filter.sql}) AND NOT EXISTS(SELECT 1 FROM notification_reads r WHERE r.notification_id=n.id AND r.operator_id=?)`).bind(id,input.notificationId??through,...filter.values,id).all<{id:string}>(),now=Date.parse(ctx.now)
  const guards:SqlPredicate[]=[trustedPredicate('EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)',[id])],mutations:SqlMutation[]=selected.results.map(n=>({kind:'insert',table:reads,row:{id:createUlid(now),created_at:now,updated_at:now,version:1,notification_id:n.id,operator_id:id,read_at:now}}))
  // A concurrent mark-read forces a clean reprepare instead of a duplicate insertion or cross-user write.
  for(const n of selected.results)guards.push(trustedPredicate(`EXISTS(SELECT 1 FROM notifications WHERE id=? AND operator_id=? AND (${filter.sql})) AND NOT EXISTS(SELECT 1 FROM notification_reads WHERE notification_id=? AND operator_id=?)`,[n.id,id,...filter.values,n.id,id]))
  const total=await db.prepare(`SELECT count(*) AS n FROM notifications n WHERE n.operator_id=? AND (${filter.sql}) AND NOT EXISTS(SELECT 1 FROM notification_reads r WHERE r.notification_id=n.id AND r.operator_id=?)`).bind(id,...filter.values,id).first<{n:number}>()
  return {commandId,action,appId:CHANNEL_APP,canonicalInputHash:hash,permit,guards,mutations,audit:[{action,subject:null,changes:[],sourceIds:[],personalContentRefs:[]}],events:[],outbox:[],committedResult:{unreadCount:Math.max(0,(total?.n??0)-selected.results.length)}}
 }
 return {list,prepareRead}
}
