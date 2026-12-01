import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {createApplicationEntityRegistry} from '../../src/core/app/composition/entities.server.ts'
import {createCommandRegistry} from '../../src/core/registry/commands.ts'
import {createAdmissionService} from '../../src/domains/admission/service.server.ts'
import {identifier,trustedPredicate} from '../../src/domains/admission/sql.server.ts'
import {createAutomationEffects} from '../../src/domains/automations/effects.server.ts'
import {createAutomationRunStore} from '../../src/domains/automations/run-store.server.ts'
import {resolveBackgroundContext} from '../../src/domains/authority/background.server.ts'
import {createReplayAccess} from '../../src/domains/authority/context.server.ts'
import {createPolicyPort} from '../../src/domains/authority/policy.server.ts'
import {registerRecordActions} from '../../src/domains/records/actions.server.ts'
import {createRecordServices} from '../../src/domains/records/service.server.ts'
import {createRecordAutomationFixture} from './automation-create-record.mjs'

export async function verifyCreateRecordCommitFence(h){
 const {appId,source,destination,sourceName,targetName,create,orders}=await createRecordAutomationFixture(h)
 const action={kind:'create_record',entityId:destination,mappings:{[targetName]:{kind:'field',fieldId:sourceName}}}
 const {data}=await h.request('/api/user-automations',{status:201,method:'POST',body:{
  commandId:createUlid(),expiresAt:new Date(Date.now()+86400000).toISOString(),
  definition:{name:'Disable before native commit',appId,entityId:source,event:'created',enabled:true,actions:[action]},
 }})
 const {id,version}=data.result.value,started=await create('Should never create an order')
 const db=h.db,store=createAutomationRunStore(db)
 await store.stage(started.commandId)
 const run=(await store.pending()).find(run=>run.automation_id===id)
 const [step]=await store.actions(run.id)
 const descriptors=await h.descriptors(),entities=createApplicationEntityRegistry(descriptors),policy=createPolicyPort(db,entities)
 const ctx=await resolveBackgroundContext(db,{credentialId:run.credential_id,principalId:run.principal_id,requestId:run.id,audience:h.origin+'/api/v1',ingress:'queue'})
 const ref=started.value.ref,scope=await policy.scope(ctx,{...ref,purpose:'read'}),descriptor=descriptors.get(appId,source)
 const subject=trustedPredicate(`EXISTS(SELECT 1 FROM ${identifier(descriptor.table.tableId)} WHERE ${identifier(descriptor.idColumn)}=? AND (${scope.rowPredicate.sql}))`,[ref.recordId,...scope.rowPredicate.values])
 assert.ok(await store.claim(run,step,subject))
 const admission=createAdmissionService(db,{...createReplayAccess(db,policy,entities),captureRecordEvents:true})
 // Interleave the real disable HTTP command after native preparation and before its atomic D1 commit.
 const commands=createCommandRegistry({...admission,async commit(ctx,plan){
  await h.request(`/api/user-automations/${id}/disable`,{method:'POST',body:{commandId:createUlid(),version}})
  return admission.commit(ctx,plan)
 }})
 const services=createRecordServices(db,descriptors,policy,'automation-fence-test-secret-long-enough')
 registerRecordActions(commands,services)
 const effects=createAutomationEffects({env:{DB:db},entities,admission,commands,descriptors,policy,reader:services.reader})
 const authorize=async()=>assert.ok(await db.prepare('SELECT 1 FROM automations WHERE id=? AND enabled=1').bind(id).first())
 await assert.rejects(effects.execute(ctx,run,step,action,scope,subject,started.value.version,authorize),{code:'version_conflict'})
 assert.deepEqual(await orders(),[])
 assert.equal(await db.prepare('SELECT state FROM command_admissions WHERE command_id=?').bind(step.idempotency_key).first(),null)
}
