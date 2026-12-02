import assert from 'node:assert/strict'
import { request } from '@playwright/test'
import { createUlid } from '../../src/core/shared/ids.ts'
import { moveAirtable } from '../../scripts/import-airtable.mjs'
import { baseHttpSession } from './base-http-session.mjs'
import { airtableClient, juniperTruth, reconcileJuniper, sampleJuniper } from './airtable-readback.mjs'
import { currency, driverDiagnostics, fieldIdentity, grantAccounting, repeatedResponseKey, repeatedRosterKey, malformedSessionDiagnostics,
 reviewedFileBinding, singleLinkPreference, sourceLossReview, provenanceGaps, reviewableAccess, unavailableAccessInventory } from './airtable-export-cases.mjs'

export async function airtableMoveInJourney(h) {
 for(const check of [currency, driverDiagnostics, fieldIdentity, grantAccounting, repeatedResponseKey, repeatedRosterKey, malformedSessionDiagnostics,
  reviewedFileBinding, singleLinkPreference, sourceLossReview, provenanceGaps, reviewableAccess, unavailableAccessInventory])await check()
 const truth = await juniperTruth()
 const ownerContext=await request.newContext({baseURL:h.origin,extraHTTPHeaders:{cookie:h.cookie,origin:h.origin},timeout:60_000})
 const owner=airtableClient(ownerContext,h.origin)
 const file={name:'juniper.airtable.json',mimeType:'application/json',buffer:truth.bytes}
 const blocked='zahra.vale@example.com',editor='devon.alvarez@example.com'
 const insert=async(email,status)=>h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member',?,?)")
  .bind(createUlid(),email,'Fixture collaborator',status,Date.now()).run()
 await insert(blocked,'inactive')
 await insert(editor,'active')
 // Base adoption lowercases the auth email and preserves the original product email.
 await h.db.prepare('UPDATE operators SET email=? WHERE email=?').bind('Devon.Alvarez@example.com',editor).run()
 const state=async()=>Object.fromEntries(await Promise.all([
  'manual_record_bases','manual_base_roles','authority_memberships','oa_operators','ik_jobs','oa_tokens',
  'record_automation_events','automation_runs','admission_events','admission_outbox','channel_notifications',
 ].map(async table=>[table,(await h.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n])))
 const before=await state(),mailBefore=(await h.mailMessages()).length
 const timings={}
 const log=label=>event=>{timings[label+'-'+event.phase]=event.seconds}
 try{
  const dry=await moveAirtable(owner.send,file,{people:true,log:log('dry')})
  assert.deepEqual(await state(),before,'Preview is read only, including accounts and roles')
  assert.ok(dry.preview.acknowledgmentRequired)
  const malformed=JSON.parse(truth.bytes)
  delete malformed.responses[Object.keys(malformed.responses).find(path=>path.includes('?offset='))]
  const csrf=(await (await owner.send('/auth/csrf')).json()).csrfToken
  const upload=async(buffer,action='preview',extra={})=>owner.send(`/api/v1/records/base-import/${action}`,{method:'POST',headers:{'x-csrf-token':csrf},
   form:{files:{...file,buffer},options:JSON.stringify({name:'',airtablePeople:true}),...extra}})
  const missing=await upload(Buffer.from(JSON.stringify(malformed)))
  assert.equal(missing.status(),400)
  assert.match((await missing.json()).error.message,/Missing Airtable response page/)
  assert.deepEqual(await state(),before)
  // Revise access at schema review, before creating any base or job.
  const recordsOnly={options:JSON.stringify({name:'',airtablePeople:false})}
  const firstPreview=await upload(file.buffer,'preview',recordsOnly)
  const recordsFingerprint=(await firstPreview.json()).data.fingerprint
  const firstReview=await upload(file.buffer,'review',{...recordsOnly,fingerprint:recordsFingerprint,acceptLoss:'true'})
  assert.equal(firstReview.status(),200)
  const revised=await upload(file.buffer,'review',{fingerprint:dry.preview.fingerprint,acceptLoss:'true'})
  assert.equal(revised.status(),200,'An owner can revise an unadopted Airtable review')
  assert.notEqual((await firstReview.json()).data.reviewId,(await revised.json()).data.reviewId)
  const {receipt}=await moveAirtable(owner.send,file,{apply:true,people:true,reviewedFingerprint:dry.preview.fingerprint,log:log('apply')})
  assert.equal(receipt.source.files.some(item=>item.name==='upload/juniper.airtable.json'&&item.size===file.buffer.length),true)
  assert.equal(receipt.airtable.people.length,64)
  assert.equal(receipt.airtable.people.filter(person=>person.state==='carried').length,63)
  const inactive=receipt.airtable.people.find(person=>person.sourceId==='usr00000000000005')
  assert.equal(inactive.state,'not-carried')
  assert.match(inactive.reason,/inactive/)
  const matched=receipt.airtable.people.find(person=>person.sourceId==='usr00000000000003')
  assert.equal(matched.role,'editor')
  assert.match(matched.reason,/Matched existing active/)
  const result=await reconcileJuniper(truth,owner,receipt)
  const after=await state()
  assert.equal(after.manual_base_roles-before.manual_base_roles,63)
  assert.equal(after.oa_operators-before.oa_operators,62)
  for(const table of ['oa_tokens','record_automation_events','automation_runs','admission_events','admission_outbox','channel_notifications'])
   assert.equal(after[table],before[table],table)
  assert.equal((await h.mailMessages()).length,mailBefore,'No delivery at the mail edge')
  const repeat=await moveAirtable(owner.send,file,{apply:true,people:true,reviewedFingerprint:dry.preview.fingerprint,log:log('repeat')})
  assert.equal(repeat.receipt.job.id,receipt.job.id)
  assert.deepEqual(repeat.receipt.airtable,receipt.airtable)
  assert.deepEqual(await state(),after,'An exact repeat creates no effects')

  const discarded=await upload(file.buffer,'review',{...recordsOnly,fingerprint:recordsFingerprint,acceptLoss:'true'})
  assert.equal(discarded.status(),409,'Only the adopted mapping replays after cutover')

  const replaced=JSON.parse(truth.bytes)
  const rosterPath=`/v0/meta/bases/${truth.baseId}`
  replaced.responses[rosterPath]=replaced.responses[rosterPath].replace('Juniper Field Services','Changed Airtable snapshot')
  const changed=Buffer.from(JSON.stringify(replaced))
  const changedPreview=await upload(changed)
  assert.equal(changedPreview.status(),200)
  const changedReview=await upload(changed,'review',{fingerprint:(await changedPreview.json()).data.fingerprint,acceptLoss:'true'})
  assert.equal(changedReview.status(),409)
  assert.deepEqual(await state(),after,'A changed snapshot is refused without a second base')

  const customerEmail='nuria.sole@example.com'
  const account=await h.db.prepare('SELECT status FROM oa_operators WHERE email=?').bind(customerEmail).first()
  assert.equal(account.status,'active')
  // This is a customer-initiated native sign-in, using the suite's local sink
  // only after asserting there was no mail or invitation during the import.
  const customerSession=await baseHttpSession(h.origin,customerEmail)
  const customerContext=await request.newContext({baseURL:h.origin,extraHTTPHeaders:{cookie:customerSession.cookie,origin:h.origin}})
  try{
   const customer=airtableClient(customerContext,h.origin)
   assert.equal((await sampleJuniper(truth,result.bySource,owner,customer)).length,5)
   const visible=(await customer.call('/api/v1/apps')).items.map(app=>app.id)
   assert.ok(visible.includes(receipt.job.appId))
   assert.ok(!visible.includes(h.appId))
   assert.ok([403,404].includes((await customer.send(`/api/v1/apps/${h.appId}/entities/${h.entityId}`)).status()))
   assert.ok([403,404].includes((await customer.send(`/api/v1/records/base-import/jobs/${receipt.job.id}/receipt.json`)).status()))
   assert.equal((await customer.send(`/api/v1/records/bases/${receipt.job.appId}/collaborators`)).status(),403)
  }finally{await customerContext.dispose()}
  console.log('AIRTABLE_MOVE_IN '+JSON.stringify(timings))
 }finally{await ownerContext.dispose()}
}
