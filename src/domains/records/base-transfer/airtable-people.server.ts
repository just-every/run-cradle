import type { AdmissionPort, SqlMutation, SqlPredicate } from '../../admission/ports'
import { AdmissionError } from '../../admission/errors'
import { canonical } from '../../admission/canonical'
import { registerTable, trustedPredicate } from '../../admission/sql.server'
import type { RequestContext } from '../../authority/ports'
import type { D1Sql } from '../../../../vendor/base/modules/import-kit/src/d1/types'
import type { ImportJob } from '../../../../vendor/base/modules/import-kit/src/types'
import type { EntitySchema } from '../contracts'
import { memberships, manualOwnerGuards, policies } from '../manual/authority.server'
import { roleTable } from '../manual/base-collaborators.server'
import { roleRules } from '../manual/role-policy'
import type { BaseRole } from '../manual/base-role'
import { airtableId, type AirtablePerson } from './airtable-source'

const nativeOperators = registerTable('oa_operators',['id','email','display_name','role','status','created_at'])
const operators = registerTable('operators',['id','name','email','active','created_at','updated_at','version'])
const action = 'base.import-airtable-people'
const command = (jobId:string) => airtableId('people',jobId)
const activeAccount = `SELECT p.id FROM operators o JOIN authority_principals p ON p.human_id=o.id
 JOIN cradle_base_operators m ON m.principal_id=p.id JOIN oa_operators a ON a.id=m.base_id
 WHERE a.email=o.email COLLATE NOCASE AND a.status='active' AND p.kind='human' AND p.state='active' AND o.active=1
 AND NOT EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=p.id)`
const unusedEmail = `NOT EXISTS(SELECT 1 FROM operators WHERE email=?)
 AND NOT EXISTS(SELECT 1 FROM oa_operators WHERE email=? COLLATE NOCASE)`
const operatorCount = `SELECT count(*) AS count FROM authority_principals p WHERE kind='human'
 AND state IN ('active','invited') AND NOT EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=p.id)`

type PersonResult = {
 sourceId:string
 role:BaseRole|null
 state:'carried'|'not-carried'|'pending'
 reason:string
 principalId?:string
}
export async function airtablePeopleReceipt(db:D1Database,jobId:string,people:AirtablePerson[],approved:boolean,ownerChanged=false):Promise<PersonResult[]>{
 const receipt = await db.prepare("SELECT result_json FROM command_admissions WHERE command_id=? AND action=? AND state='committed'")
  .bind(command(jobId),action).first<{result_json:string}>()
 if(receipt)return (JSON.parse(receipt.result_json) as {value:PersonResult[]}).value
 if(approved&&ownerChanged)return people.map(({sourceId,role})=>({sourceId,role,state:'not-carried',
  reason:'Access approval did not transfer to the restored owner. Review current access in People.'}))
 return people.map(({sourceId,role})=>({sourceId,role,state:approved?'pending':'not-carried',
  reason:approved?'Base access is applied after the records job completes.':'The owner did not approve access migration.'}))
}

export async function finishAirtablePeople(
 db:D1Database, admission:AdmissionPort, ctx:RequestContext, job:ImportJob, authority:D1Sql,
 people:AirtablePerson[], schemas:EntitySchema[], schemaPreviewId:string,
){
 const appId = job.destination, commandId = command(job.id), inputHash = job.fingerprint
 if(await admission.replay(ctx,commandId,action,appId,inputHash))return
 const guards:SqlPredicate[] = [
  ...manualOwnerGuards(ctx),trustedPredicate(authority.sql,authority.params??[]),
  trustedPredicate("EXISTS(SELECT 1 FROM ik_jobs WHERE id=? AND destination=? AND principal_id=? AND fingerprint=? AND state='completed')",
   [job.id,appId,ctx.principal.id,job.fingerprint]),
  trustedPredicate(`EXISTS(SELECT 1 FROM manual_record_bases b JOIN manual_record_releases r ON r.id=b.release_id
   WHERE b.id=? AND r.preview_id=?)`,[appId,schemaPreviewId]),
 ]
 const current = await db.prepare(`SELECT o.email,o.id,(${activeAccount} AND o.email=source.email) AS active_id
  FROM operators o JOIN (SELECT value AS email FROM json_each(?)) source ON o.email=source.email`)
  .bind(JSON.stringify([...new Set(people.map(p=>p.email))])).all<{email:string;id:string;active_id:string|null}>()
 const matching = new Map(current.results.map(row=>[row.email.toLowerCase(),row]))
 const native = await db.prepare('SELECT lower(email) AS email FROM oa_operators WHERE lower(email) IN (SELECT value FROM json_each(?))')
  .bind(JSON.stringify([...new Set(people.map(p=>p.email))])).all<{email:string}>()
 const nativeEmails = new Set(native.results.map(row=>row.email))
 const baseMembers = await db.prepare(`SELECT m.principal_id,r.role FROM authority_memberships m
  LEFT JOIN manual_base_roles r ON r.app_id=m.app_id AND r.principal_id=m.principal_id AND r.policy_id=m.policy_id AND m.state='active'
  WHERE m.app_id=?`).bind(appId).all<{principal_id:string;role:BaseRole|null}>()
 const existingRoles = new Map(baseMembers.results.map(row=>[row.principal_id,row.role]))
 existingRoles.set(ctx.principal.id,'owner')
 const {count} = (await db.prepare(operatorCount).first<{count:number}>())!
 const emailCounts = new Map<string,number>()
 for(const {email} of people)emailCounts.set(email,(emailCounts.get(email)??0)+1)

 const created:SqlMutation[] = [], accounts:SqlMutation[] = [], rolePolicies:SqlMutation[] = [], grants:SqlMutation[] = [], roles:SqlMutation[] = []
 const results:PersonResult[] = [], now = Date.parse(ctx.now)
 for(const {sourceId,email,name,role} of people){
  const skipped = (reason:string) => results.push({sourceId,role,state:'not-carried',reason})
  if(!role){skipped('Airtable lists no active permission for this person.');continue}
  if(emailCounts.get(email)!>1){skipped('Distinct Airtable user IDs share this email. No access was granted.');continue}
  const prior = matching.get(email)
  const activeId = prior?.active_id
  if(!activeId && (prior||nativeEmails.has(email))){
   skipped('A destination identity exists but is inactive, invited, a guest or has no active authentication mapping. Its state was preserved.')
   continue
  }
  const principalId = activeId ?? airtableId('operator',appId,sourceId)
  if(existingRoles.has(principalId)){
   if(existingRoles.get(principalId)!==role){skipped('The person has a different existing base role. It was preserved.');continue}
   guards.push(trustedPredicate(`(${activeAccount} AND o.email=?)=?`,[email,principalId]))
   guards.push(principalId===ctx.principal.id
    ? trustedPredicate('EXISTS(SELECT 1 FROM manual_record_bases WHERE id=? AND owner_id=?)',[appId,principalId])
    : trustedPredicate(`EXISTS(SELECT 1 FROM manual_base_roles r JOIN authority_memberships m
      ON m.app_id=r.app_id AND m.principal_id=r.principal_id AND m.policy_id=r.policy_id
      WHERE r.app_id=? AND r.principal_id=? AND r.role=? AND m.state='active')`,[appId,principalId,role]))
   results.push({sourceId,role,state:'carried',principalId,reason:'Existing active base access matches.'})
   continue
  }

  if(!activeId){
   if(count+created.length>=100){skipped('The Cradle installation has reached its 100-operator capacity.');continue}
   guards.push(trustedPredicate(unusedEmail,[email,email]))
   // Inserting the product identity first lets the existing OA projection
   // trigger attach its active account to this exact identity.
   created.push({kind:'insert',table:operators,row:{id:principalId,name,email,active:1,created_at:now,updated_at:now,version:1}})
   accounts.push({kind:'insert',table:nativeOperators,row:{id:principalId,email,display_name:name,role:'member',status:'active',created_at:now}})
  }else{
   guards.push(trustedPredicate(`(${activeAccount} AND o.email=?)=?`,[email,principalId]))
  }
  guards.push(trustedPredicate('NOT EXISTS(SELECT 1 FROM authority_memberships WHERE app_id=? AND principal_id=?)',[appId,principalId]))
  const policyId = airtableId('person-policy',appId,sourceId)
  rolePolicies.push({kind:'insert',table:policies,row:{id:policyId,app_id:appId,name:`Base ${role}`,
   rules_json:canonical(roleRules(principalId,role,schemas)),version:1,created_at:now,updated_at:now}})
  grants.push({kind:'insert',table:memberships,row:{app_id:appId,principal_id:principalId,policy_id:policyId,legacy:0,state:'active',version:1}})
  roles.push({kind:'insert',table:roleTable,row:{app_id:appId,principal_id:principalId,role,policy_id:policyId,
   destructive:0,version:1,created_at:ctx.now,updated_at:ctx.now}})
  results.push({sourceId,role,state:'carried',principalId,reason:activeId?'Matched existing active operator.':'Created active operator without an invitation.'})
 }
 if(created.length)guards.push(trustedPredicate(`(${operatorCount})+?<=100`,[created.length]))
 await admission.commit(ctx,{
  commandId,action,appId,canonicalInputHash:inputHash,
  permit:{actor:{id:ctx.principal.id,kind:'human'},action,appId,grantId:null,grantVersion:null,policyVersion:0,
   validUntil:ctx.principal.expiresAt,guards:[],reservationMutations:[],reservationIds:[]},
  guards,mutations:[...created,...accounts,...rolePolicies,...grants,...roles],
  audit:[{action,subject:null,changes:[],sourceIds:[],personalContentRefs:results.flatMap(result=>result.principalId?[result.principalId]:[])}],
  events:[],outbox:[],committedResult:results,
 })
}
