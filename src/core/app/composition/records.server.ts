import seed from '../../../../seed.json'
import { createProductAuth } from '../../../domains/authority/product-auth.server'
import { sharedViewPrefix } from '../../../domains/records/view-share/contracts'
import { createViewShares } from '../../../domains/records/view-share/service.server'
import { sharedViewHttp } from '../../../domains/records/view-share/http.server'
import { createRecordWatches } from '../../../domains/records/watches.server'
import {createRecordAssignmentDelivery} from '../../../domains/channels/record-assignment.server'
import {createRecordRest} from '../../../domains/records/rest/service.server'
import {metadataTrash} from '../../../domains/records/trash/metadata.server'
import {recordTrashService} from '../../../domains/records/trash/service.server'
import {recordTrashHttp} from '../../../domains/records/trash/http.server'
import {prepareSheetsSource} from '../../../domains/records/sheets/source'
import {prepareWorkbookSource} from '../../../domains/records/workbooks/source'
import {createCalendarFeeds} from '../../../domains/records/calendar-feed.server'
import {calendarFeedHttp} from '../../../domains/records/calendar-feed-http.server'
import { createBaseExport } from '../../../domains/records/base-transfer/export-json.server'
import { baseExportHttp } from '../../../domains/records/base-transfer/export-http.server'
import { prepareJsonSource } from '../../../domains/records/base-transfer/source-json'
import { previewJsonImport } from '../../../domains/records/base-transfer/plan-json'
import { createJsonIdentityPreflight } from '../../../domains/records/base-transfer/json-identities.server'
import { createBaseImportService } from '../../../domains/records/base-transfer/service.server'
import { prepareSmartsheetSource } from '../../../domains/records/base-transfer/smartsheet/source'
import { smartsheetFilename } from '../../../domains/records/base-transfer/smartsheet/format'
import { baseImportHttp } from '../../../domains/records/base-transfer/http.server'
import { createImportPreviewAuthentication } from '../../../domains/records/base-transfer/authority-preview.server'
import { prepareCsvSource, allocateImportIdentities } from '../../../domains/records/base-transfer/source'
import { previewBaseImport } from '../../../domains/records/base-transfer/plan'
import { createRecordsCsv } from '../../../domains/records/csv.server'
import { recordsCsvHttp } from '../../../domains/records/csv-http.server'
import { createManualSchemas } from '../../../domains/records/manual/service.server'
import { manualSchemaHttp } from '../../../domains/records/manual/http.server'
import { createReleaseCore } from '../../../domains/records/manual/release.server'
import { createProposalAgent } from '../../../domains/records/manual/proposal-agent.server'
import { createProposalReview } from '../../../domains/records/manual/proposal-review.server'
import { registerProposalTools } from '../../../domains/records/manual/proposal-commands.server'
import { proposalHttp } from '../../../domains/records/manual/proposal-http.server'
import { registerRecordActions, createAuthorizedRecordCreatePreparer } from '../../../domains/records/actions.server'
import { registerRecordFormActions } from '../../../domains/records/form-actions.server'
import {createApprovalQueues} from '../../../domains/records/approval-queues/service.server'
import {registerApprovalQueueCommands} from '../../../domains/records/approval-queues/commands.server'
import { createPublicFormLinks } from '../../../domains/records/public-forms/links.server'
import { createPublicFormService } from '../../../domains/records/public-forms/service.server'
import { publicFormHttp } from '../../../domains/records/public-forms/http.server'
import type { Platform } from '../../platform'
import type { ServerFoundation } from '../foundation.server'
import {createUlid} from '../../shared/ids'
import { ApiError } from '../../registry/errors'
import { createReferenceAccess } from '../../../domains/authority/reference.server'
import { createModelConfiguration } from '../../../domains/execution/configuration.server'
import { createModelEgress } from '../../../domains/execution/egress.server'
import { createEvidenceWriteAccess } from '../../../domains/evidence/write-access.server'
import { createSourceService } from '../../../domains/evidence/source.server'
import { createEvidenceDetail } from '../../../domains/evidence/detail.server'
import { createEvidenceAttachmentPort } from '../../../domains/evidence/attachments.server'
import { prepareCanonicalInvalidation } from '../../../domains/evidence/canonical-invalidation.server'
import { createCaseReferenceReader } from '../../../domains/operations/references.server'
import { createRecordServices } from '../../../domains/records/service.server'
import { createRecordHttp } from '../../../domains/records/routes.server'
import { createInterfaces } from '../../../domains/records/interfaces/service.server'
import { interfaceHttp } from '../../../domains/records/interfaces/http.server'
import { createEvidenceHttp } from '../../../domains/evidence/http.server'
import { createEvidenceHistoryHttp } from '../../../domains/evidence/history-http.server'
import { createCommentService } from '../../../domains/evidence/comments.server'
import { createCommentMentions } from '../../../domains/evidence/comment-mentions.server'
import { createCommentReader } from '../../../domains/evidence/comment-reader.server'
import { registerCommentCommands } from '../../../domains/evidence/comment-commands.server'
import { createAuditReader } from '../../../domains/admission/audit.server'
import type { EvidenceDependencies } from '../../../domains/evidence/ports'
import { REPAIRS_APP_ID } from '../../../apps/repairs/model'
import { resolveRepairCapture } from '../../../apps/repairs/capture.server'

export function createRecordsComposition(platform: Platform, foundation: ServerFoundation) {
  const db=platform.bindings.DB, {policy,descriptors,entities,admission}=foundation
  const modelConfiguration=createModelConfiguration({db,policy,async currentRelease(_ctx,appId){
    const live=await db.prepare("SELECT l.release_id FROM live_app_releases l JOIN app_releases r ON r.id=l.release_id WHERE l.app_id=? AND r.state='live' AND r.source_hash=l.source_hash").bind(appId).first<{release_id:string}>()
    if(!live)throw new ApiError('unconfigured','This application has no adopted model runtime release.')
    return {releaseId:live.release_id}
  }})
  const deps:EvidenceDependencies={db,bucket:platform.bindings.FILES,policy,admission,access:{
    checkReference:async(ctx,ref,fields,purpose)=>{await createReferenceAccess(db,policy,entities)(ctx,ref,fields,purpose)},
    prepareWrite:createEvidenceWriteAccess(db,policy,descriptors),
    egress:createModelEgress({db,policy,profile:modelConfiguration.profile}),
  }}
  const sources=createSourceService(deps)
  const mentions=createCommentMentions(deps,entities,platform.auth.configuration.appOrigin),comments=createCommentService(deps,mentions,descriptors)
  registerCommentCommands(foundation.commands,comments)
  const commentReader=createCommentReader(deps,descriptors,platform.auth.configuration.sessionSecret)
  const activeCases=createCaseReferenceReader({db,policy,descriptors,evidence:sources})
  const services=createRecordServices(db,descriptors,policy,platform.auth.configuration.sessionSecret,
    createEvidenceDetail(deps,activeCases),createEvidenceAttachmentPort(deps),
    (ctx,change)=>prepareCanonicalInvalidation(db,ctx,change.before),
    createRecordAssignmentDelivery(db,entities,platform.auth.configuration.appOrigin))
  registerRecordActions(foundation.commands,services)
  const preparePublicForm=registerRecordFormActions(foundation.commands,{metadata:services.metadata,policy,prepareCreate:createAuthorizedRecordCreatePreparer(services),templates:services.templates})
  const {appOrigin:origin,sessionSecret:signingKey}=platform.auth.configuration
  const {TURNSTILE_SITE_KEY:siteKey,TURNSTILE_SECRET_KEY:turnstileSecret}=platform.bindings
  const formLinks=createPublicFormLinks(db,services.metadata,policy,{origin,signingKey,siteKey,secret:turnstileSecret})
  const publicForms=createPublicFormService({db,links:formLinks,metadata:services.metadata,prepare:preparePublicForm,admission,
    origin,signingKey,turnstileSecret,rate:createProductAuth(db,platform.auth.configuration).rate})
  const authConfig = platform.auth.configuration
  const viewShares = createViewShares(db, services, {
    appOrigin: authConfig.appOrigin,
    sessionSecret: authConfig.sessionSecret,
    requestsPerMinute: seed.limits.publicRequestsPerIpPerMinute[sharedViewPrefix],
  }, createProductAuth(db, authConfig).rate)
  const approvalQueues=createApprovalQueues(db,policy,descriptors,services.reader)
  registerApprovalQueueCommands(foundation.commands,approvalQueues,services.writer,comments)
  const manual=createManualSchemas(db,policy,admission,descriptors)
  const csv=createRecordsCsv(db,services,admission)
  const importManual=createManualSchemas(db,policy,foundation.inertAdmission,descriptors)
  const releaseCore=createReleaseCore(db,policy,admission,descriptors),proposalReview=createProposalReview(db,policy,admission,releaseCore)
  registerProposalTools(foundation.commands,createProposalAgent(db,policy,descriptors,releaseCore))
  const jsonIdentities=createJsonIdentityPreflight(db,descriptors)
  const baseImport=createBaseImportService(db,policy,descriptors,importManual,(source,options,ids)=>source.format==='cradle-base-v1'?previewJsonImport(source,options,ids):previewBaseImport(source,options,ids))
  const audit=createAuditReader(db,policy,(ctx,ref)=>deps.access.checkReference(ctx,ref,[],'read'),{
    cursorSecret:platform.auth.configuration.sessionSecret,
    projectCell:services.reader.projectCell,
    async projectSourceIds(ctx,ids){const allowed:string[]=[];for(const id of ids){try{await sources.source(ctx,id);allowed.push(id)}catch(error){if(!(error instanceof Error)||!('code' in error)||!['forbidden','not_found'].includes(String(error.code)))throw error}}return allowed},
  })
  const authenticate=(request:Request,requestId:string)=>foundation.authenticate(request,'http',requestId)
  const evidenceHttp=createEvidenceHttp({...deps,authenticate,cursorSecret:platform.auth.configuration.sessionSecret,
    async resolveCapture(ctx,appId,subject,kind){
      if(appId===REPAIRS_APP_ID)return resolveRepairCapture({db,policy})(ctx,appId,subject,kind)
      if(!subject||subject.appId!==appId)throw new ApiError('validation','Capture requires the current record or intake subject.')
      const descriptor=descriptors.get(appId,subject.entityId),scope=await policy.scope(ctx,{appId,entityId:subject.entityId,purpose:'read'})
      const fieldIds=descriptor.schema.fields.filter(field=>!field.readOnly&&scope.writableFieldIds.includes(field.id)&&scope.readableFieldIds.includes(field.id)&&(kind==='file'?field.type==='attachment':['text','attachment'].includes(field.type))).map(field=>field.id)
      if(!fieldIds.length)throw new ApiError('forbidden','This record has no writable source fields.')
      await deps.access.prepareWrite(ctx,subject,fieldIds,kind==='file'?'upload':'capture')
      return {subject,fieldIds}
    },
  })
  return {interfaceHttp:interfaceHttp(createInterfaces(db,services,admission),foundation.authenticate),viewShares, viewShareHttp: sharedViewHttp(viewShares, foundation.authenticate), trashHttp:recordTrashHttp(recordTrashService(db,services,admission),request=>foundation.authenticate(request,'http',createUlid()),metadataTrash(db,services,admission)),csv,calendarFeedHttp:calendarFeedHttp(createCalendarFeeds(db,services.metadata,policy,platform.auth.configuration.appOrigin),foundation.authenticate),deps,sources,services,audit,comments:commentReader,modelConfiguration,evidenceHttp,baseExportHttp:baseExportHttp(createBaseExport(db,services),foundation.authenticate),baseImportHttp:baseImportHttp(baseImport,{prepare:artifacts=>artifacts.length===1&&smartsheetFilename(artifacts[0]!.filename)?prepareSmartsheetSource(artifacts[0]!):artifacts.length===1&&artifacts[0]!.filename.endsWith('.sheets.json')?prepareSheetsSource(artifacts[0]!):artifacts.length===1&&artifacts[0]!.filename.toLowerCase().endsWith('.json')?prepareJsonSource(artifacts[0]!):artifacts.length===1&&/\.xls[xm]$/i.test(artifacts[0]!.filename)?prepareWorkbookSource(artifacts[0]!):prepareCsvSource(artifacts),identities:source=>source.format==='cradle-base-v1'?jsonIdentities.allocate(source):allocateImportIdentities(source),validateIdentities:(source,ids)=>source.format==='cradle-base-v1'?jsonIdentities.validate(source,ids):undefined},foundation.authenticate,createImportPreviewAuthentication(db,platform.auth.configuration)),csvHttp:recordsCsvHttp(csv,foundation.authenticate),manualHttp:manualSchemaHttp(manual,proposalReview,foundation.authenticate),proposalHttp:proposalHttp(foundation.commands,foundation.authenticate),
    publicForms, publicFormHttp:publicFormHttp(formLinks,publicForms,foundation.authenticate),
    http:createRecordHttp({...services,approvalQueues,watches:createRecordWatches(db,services),rest:createRecordRest(db,services,admission),authenticate:foundation.authenticate}),
    historyHttp:createEvidenceHistoryHttp({...deps,authenticate,audit,cursorSecret:platform.auth.configuration.sessionSecret,comments:commentReader,mentions}),
  }
}
