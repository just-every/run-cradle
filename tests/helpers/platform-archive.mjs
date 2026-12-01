import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {Miniflare,convertV4MiniflareOptions,Log,LogLevel} from 'miniflare'
import {createPortability} from '@runeditrun/rer/modules/portability'
import {exportArchive} from '@runeditrun/rer/modules/portability/files'
import {installationBucket} from '../../scripts/portability/bucket.mjs'
import {portabilityPolicy,transient} from '../../scripts/portability/policy.mjs'
import {derivedSearch} from '../../scripts/portability/records.mjs'
import {seedData,useRuntimeBindings} from './rer-data-fixture.mjs'

const {unstable_splitSqlQuery:split}=createRequire(import.meta.url)('wrangler')
// RER Platform's ledger DDL. Its runner applies each file in plan order as one
// request holding the file's ledger row and its statements, DDL text unchanged.
export const platformLedger='CREATE TABLE rer_migrations (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
export async function platformInstall(db){
 const {migrations}=JSON.parse(await readFile('management/integration/deployment-spec.json','utf8'))
 await db.prepare(platformLedger).run()
 for(const m of migrations)await db.batch([db.prepare('INSERT INTO rer_migrations(name,sha256) VALUES(?,?)').bind(m.name,m.sha256),...split(m.sql).map(sql=>db.prepare(sql))])
}

async function seedRecordWatches(db){
 const {LAUNCH_APP_ID,launchEntities}=await import('../../src/apps/launch/contracts.ts')
 const {id:recordId}=await db.prepare('SELECT id FROM campaigns ORDER BY id LIMIT 1').first()
 const appId=LAUNCH_APP_ID,entityId=launchEntities.campaign,at='2026-10-11T00:00:00.000Z'
 const subject=JSON.stringify({appId,entityId,recordId})
 await db.batch([
  db.prepare("INSERT INTO record_watches VALUES('archive-watch','owner',?,?,'record',?,'daily',?,?)").bind(appId,entityId,recordId,at,at),
  db.prepare(`INSERT INTO command_admissions(command_id,batch_nonce,actor_id,actor_kind,app_id,action,input_hash,state,result_json,access_json,created_at,updated_at)
    VALUES('archive-watch-source','archive-watch-source','watch-actor','human',?,'record.patch',?,'committed','{}','{}',?,?)`).bind(appId,'0'.repeat(64),at,at),
  db.prepare(`INSERT INTO admission_audit(id,command_id,actor_id,actor_kind,app_id,action,subject_json,changes_json,source_ids_json,personal_refs_json,created_at)
    SELECT value,'archive-watch-source','watch-actor','human',?,'record.patch',?,'[]','[]','[]',? FROM json_each(?)`)
    .bind(appId,subject,at,JSON.stringify(['archive-watch-published','archive-watch-pending'])),
  db.prepare(`INSERT INTO notifications(id,created_at,updated_at,operator_id,kind,subject_id,title,body)
    VALUES('archive-watch-notice',?,?,'owner','record-watch',?,'Watched record changed','Open the record to review the change.')`).bind(Date.parse(at),Date.parse(at),recordId),
  db.prepare(`INSERT INTO record_watch_events(event_id,operator_id,command_id,created_at,watch_ids,digest_date,notification_id)
    VALUES('archive-watch-published','owner','archive-watch-source',?,'[]',NULL,'archive-watch-notice'),
          ('archive-watch-pending','owner','archive-watch-source',?,'["archive-watch"]','2026-10-11',NULL)`).bind(at,at),
 ])
}

/** Native exports of a populated Platform-installed database: platform.rer, and unknown.rer carrying one table no migration made. */
export async function platformArchive(directory){
 const runtime=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response(null)}}',log:new Log(LogLevel.ERROR),d1Databases:{DB:'platform-archive'},r2Buckets:{FILES:'platform-files'}}))
 try{
  const db=await runtime.getD1Database('DB'),bucket=await runtime.getR2Bucket('FILES')
  await platformInstall(db)
  const ledger=(await db.prepare('SELECT name,sha256 FROM rer_migrations ORDER BY rowid').all()).results
  await db.prepare("INSERT INTO operators(id,created_at,updated_at,name,email,active) VALUES('owner',1,2,'Maya Chen','maya@example.test',1)").run()
  await db.prepare("INSERT INTO workspace(id,created_at,updated_at,name,timezone,currency) VALUES('workspace',1,2,'Northwind launch','UTC','USD')").run()
  const release=useRuntimeBindings(process.cwd(),{DB:db,FILES:bucket})
  try{await seedData(process.cwd())}finally{release()}
  await seedRecordWatches(db)
  const service=await createPortability({db,buckets:{FILES:installationBucket(db,bucket)},policy:{...portabilityPolicy,derivedTables:await derivedSearch(db)}})
  await exportArchive(service,directory+'/platform.rer',transient)
  await db.prepare('CREATE TABLE owner_unknown (id TEXT PRIMARY KEY, value TEXT)').run()
  await db.prepare("INSERT INTO owner_unknown VALUES('one','must refuse')").run()
  await exportArchive(service,directory+'/unknown.rer',transient)
  return ledger
 }finally{await runtime.dispose()}
}
