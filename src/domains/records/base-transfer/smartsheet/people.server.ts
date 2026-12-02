import { createUlid } from '../../../../core/shared/ids'
import { AdmissionError } from '../../../admission/errors'
import { and } from '../../../admission/sql.server'
import type { RequestContext } from '../../../authority/ports'
import type { EntitySchema } from '../../contracts'
import { baseAccess } from '../../manual/base-access.server'
import type { BaseRole } from '../../manual/base-role'
import { roleRules } from '../../manual/role-policy'
import type { ImportStatus } from '../contracts'
import type { Person, Share, SmartsheetSource } from './format'

const mappedRoles=new Map<string,BaseRole>([['VIEWER','read-only'],['COMMENTER','commenter'],['EDITOR','editor']])
type Decision={id:string;state:'carried'|'not-carried';reason?:string;sheetId?:string}
type PeopleReceipt={people:Decision[];shares:Decision[]}
type LocalPerson={id:string|null;status:string|null;state:string|null;email:string;active:number;guest:number}
const result=(id:string,reason?:string):Decision=>reason?{id,state:'not-carried',reason}:{id,state:'carried'}

function checkShares(shares:Share[],sheets:number,owner:boolean,hasLocks:boolean){
 if(!shares.length)return {role:undefined,reason:undefined}
 const role=shares[0].accessLevel
 // Collapse duplicate grants only if they agree. A base role covers every table.
 if(new Set(shares.map(s=>s.sheetId)).size!==sheets||shares.some(s=>s.accessLevel!==role))
  return {reason:'Sheet access differs across the selection. A base-wide role would change access.'}
 if(role==='OWNER'&&owner)return {}
 if(role==='EDITOR'&&hasLocks)return {reason:'The export contains sheet, column or row locks that Cradle cannot enforce for editors.'}
 if(!owner&&mappedRoles.has(role))return {role:mappedRoles.get(role)}
 return {reason:'This sharing role has no equivalent with the same authority in the destination.'}
}

/** Only called for a fully reconciled import after the owner's explicit review.
 * The same D1 transaction provisions active accounts, installs base-scoped grants
 * and records their results. No sign-in links, invites, events or mail are made.
 */
export async function applyPeople(db:D1Database,ctx:RequestContext,status:ImportStatus,source:SmartsheetSource,schemas:EntitySchema[]):Promise<PeopleReceipt>{
 const {job}=status
 const load=async()=>db.prepare('SELECT receipt_json FROM smartsheet_people_receipts WHERE job_id=?').bind(job.id).first<{receipt_json:string}>()
 const original=await load()
 if(original)return JSON.parse(original.receipt_json)
 if(job.state!=='completed'||status.restoreHeld||!status.reconciliation.ok)throw new AdmissionError('version_conflict','Complete and reconcile the records import before carrying people.')
 const authority=await baseAccess(db,ctx,job.destination)
 if(authority?.ownerId!==ctx.principal.id)throw new AdmissionError('forbidden','The active owner who adopted this Smartsheet import must finish it.')
 const guard=and(...authority.guards)
 const assertions=[db.prepare(`SELECT CASE WHEN (${guard.sql}) AND EXISTS(SELECT 1 FROM ik_jobs WHERE id=? AND state='completed' AND cradle_restore_hold=0) THEN 1 ELSE json_extract('Smartsheet import authority changed','$') END`).bind(...guard.values,job.id)]
 assertions.push(db.prepare(`SELECT CASE WHEN (SELECT COUNT(*) FROM record_schemas WHERE app_id=?)=?
  AND NOT EXISTS(SELECT 1 FROM record_schemas WHERE app_id=? AND (version<>1 OR id NOT IN (SELECT value FROM json_each(?))))
  THEN 1 ELSE json_extract('Smartsheet destination schema changed','$') END`)
  .bind(job.destination,schemas.length,job.destination,JSON.stringify(schemas.map(schema=>schema.id))))
 const people:Decision[]=[],shares:Decision[]=[],writes:D1PreparedStatement[]=[],byPerson=new Map<string,Share[]>()
 const emailToPerson=new Map(source.people.map(person=>[person.email,person]))
 const idToPerson=new Map(source.people.map(person=>[person.id,person]))
 const shareResult=(share:Share,reason?:string)=>shares.push({...result(share.id,reason),sheetId:share.sheetId})
 const now=Date.parse(ctx.now)
 for(const share of source.shares){
  if(share.type==='GROUP'){shareResult(share,'Group membership is not in this export. No group access was granted.');continue}
  const person=share.userId?idToPerson.get(share.userId):share.email?emailToPerson.get(share.email):undefined
  if(!person||share.email&&share.email!==person.email){shareResult(share,'Share does not match a verified user ID and email in the supplied roster.');continue}
  const list=byPerson.get(person.id)??[];list.push(share);byPerson.set(person.id,list)
 }
 const locals=(await db.prepare(`SELECT o.email,p.id,p.state,b.status,o.active,EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=p.id) guest FROM operators o
 LEFT JOIN authority_principals p ON p.human_id=o.id LEFT JOIN cradle_base_operators m ON m.principal_id=p.id
 LEFT JOIN oa_operators b ON b.id=m.base_id WHERE o.email IN (SELECT value FROM json_each(?))`)
  .bind(JSON.stringify(source.people.map(person=>person.email))).all<LocalPerson>()).results
 const localByEmail=new Map(locals.map(local=>[local.email,local]))
 const memberships=new Set((await db.prepare('SELECT principal_id FROM authority_memberships WHERE app_id=?').bind(job.destination).all<{principal_id:string}>()).results.map(row=>row.principal_id))
 const capacity=await db.prepare(`SELECT COUNT(*) count FROM authority_principals p WHERE kind='human' AND state IN ('active','invited')
 AND NOT EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=p.id)`).first<{count:number}>()
 const hasLocks=source.omissions.some(item=>['sheetLocks','columnLocks','rowLocks'].includes(item.kind))
 let allocated=0
 for(const person of source.people){
  const local=localByEmail.get(person.email),grants=byPerson.get(person.id)??[],owner=local?.id===ctx.principal.id
  const invalid=person.status!=='ACTIVE'?`Source status ${person.status}; only active accounts are provisioned.`:
   local?.guest?'An existing destination guest remains scoped to its original access.':
   local&&(!local.id||!local.active||local.state!=='active'||local.status!=='active')?'An existing destination identity is inactive or has no native sign-in; it was left unchanged.':
   !local&&capacity!.count+allocated>=100?'Cradle’s 100-operator capacity is reached.':undefined
  people.push(result(person.id,invalid))
  if(invalid){for(const share of grants)shareResult(share,invalid);continue}
  if(!local){assertions.push(db.prepare("SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM operators WHERE email=?) AND NOT EXISTS(SELECT 1 FROM oa_operators WHERE email=?) THEN 1 ELSE json_extract('Smartsheet account changed','$') END").bind(person.email,person.email));writes.push(provision(db,person,now));allocated++}
  else assertions.push(db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM operators o JOIN authority_principals p ON p.human_id=o.id
   JOIN cradle_base_operators m ON m.principal_id=p.id JOIN oa_operators b ON b.id=m.base_id
   WHERE o.email=? AND p.id=? AND o.active=1 AND p.state='active' AND b.status='active' AND NOT EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=p.id))
   THEN 1 ELSE json_extract('Smartsheet account changed','$') END`).bind(person.email,local.id))
  const mapped=checkShares(grants,schemas.length,owner,hasLocks)
  const conflict=local?.id&&!owner&&memberships.has(local.id)?'Destination base membership already exists; its authority was left unchanged.':undefined
  for(const share of grants)shareResult(share,conflict??mapped.reason)
  if(mapped.role&&!conflict){
   // Native auth projects a new principal during INSERT. SQL resolves that ID
   // within this transaction, and uses it in the same policy as ordinary roles.
   writes.push(...grant(db,job.destination,person.email,mapped.role,schemas,ctx.now))
  }
 }
 if(allocated)assertions.push(db.prepare(`SELECT CASE WHEN (SELECT COUNT(*) FROM authority_principals p WHERE kind='human' AND state IN ('active','invited')
  AND NOT EXISTS(SELECT 1 FROM authority_guests g WHERE g.principal_id=p.id))+?<=100 THEN 1 ELSE json_extract('Operator capacity changed','$') END`).bind(allocated))
 const receipt={people,shares}
 try{
  await db.batch([...assertions,db.prepare('INSERT INTO smartsheet_people_receipts(job_id,receipt_json) VALUES(?,?)').bind(job.id,JSON.stringify(receipt)),...writes])
 }catch(error){
  const replay=await load()
  if(replay)return JSON.parse(replay.receipt_json)
  throw error
 }
 return receipt
}
export async function recordedPeople(db:D1Database,jobId:string):Promise<PeopleReceipt|undefined>{
 const row=await db.prepare('SELECT receipt_json FROM smartsheet_people_receipts WHERE job_id=?').bind(jobId).first<{receipt_json:string}>()
 return row?JSON.parse(row.receipt_json):undefined
}
function provision(db:D1Database,person:Person,now:number){
 return db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at) VALUES(?,?,?,'member','active',1,?)")
  .bind(crypto.randomUUID(),person.email,person.name,now)
}
function grant(db:D1Database,appId:string,email:string,role:BaseRole,schemas:EntitySchema[],now:string){
 const policyId=createUlid(),placeholder='00000000000000000000000000',time=Date.parse(now)
 const principal='(SELECT p.id FROM authority_principals p JOIN operators o ON o.id=p.human_id WHERE o.email=? AND p.state=\'active\')'
 return [
  db.prepare(`INSERT INTO authority_policies(id,app_id,name,rules_json,version,created_at,updated_at)
   SELECT ?,?,?,json_group_array(json_set(value,'$.principals[0].id',${principal})),1,?,? FROM json_each(?)`)
   .bind(policyId,appId,`Base ${role}`,email,time,time,JSON.stringify(roleRules(placeholder,role,schemas))),
  db.prepare(`INSERT INTO authority_memberships(app_id,principal_id,policy_id,state,legacy,version) VALUES(?,${principal},?,'active',0,1)`).bind(appId,email,policyId),
  db.prepare(`INSERT INTO manual_base_roles(app_id,principal_id,role,destructive,policy_id,version,created_at,updated_at)
   VALUES(?,${principal},?,0,?,1,?,?)`).bind(appId,email,role,policyId,now,now),
 ]
}
