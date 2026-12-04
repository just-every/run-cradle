import {warehouseR2Restart} from './warehouse-r2-restart.mjs'
import {warehouseManifestBase} from './warehouse-manifest-base.mjs'
import {traceErasureBatch} from './warehouse-erasure-diagnostics.mjs'
import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import { createUlid, LAUNCH_APP_ID, launchEntities, launchFieldIds } from './launch-authority-runtime.mjs'
import {createHash} from 'node:crypto'
import { parquetMetadata, parquetReadObjects } from 'hyparquet'
import { parseCsv } from '../../src/domains/portability/csv.ts'

const bytes = value => new TextEncoder().encode(value)
const unpack = text => parseCsv(bytes(text))
const campaignFields = (code, name, ownerId) => ({ code, name, ownerId, startDate: '2026-01-01', launchDate: '2027-12-01', objective: 'Private analysis note', statusSummary: '', phase: 'Planning', status: 'On track', health: 50, budgetMinor: 100, spendMinor: 0, tags: [], customFields: {} })

/** [SYNC-002] Settings and data writes cross the emitted Worker's public doors.
 * R2 reads observe the same local bucket used by its scheduled handler. */
export async function warehouseExportJourney(doors, world, edge) {
 const manifestBase=await warehouseManifestBase(doors)
 const formats=[]
 for(const destination of ['r2','s3','bigquery','snowflake'])for(const format of ['csv','parquet'])formats.push(await exportFormatJourney(doors,world,format,destination,edge,manifestBase))
 // A native role transition invalidates sessions. One transition exercises the
 // same owner-loss behavior for the entire destination/format matrix.
 const otherBase=await doors.h.db.prepare('SELECT base_id FROM cradle_base_operators WHERE principal_id=?').bind(world.other.id).first('base_id')
 const changeRole=async role=>{
  // The destination matrix can outlast the owner's recent-authentication window.
  const owner=await doors.h.signIn(world.adminId)
  const response=await doors.h.request(owner,'/auth/operator/role',{method:'POST',body:JSON.stringify({operatorId:otherBase,role})})
  assert.equal(response.status,200,await response.clone().text())
 }
 await changeRole('owner')
 const temporaryOwner=await doors.h.signIn(world.other.id)
 for(const result of formats)await result.ownerProbe(temporaryOwner)
 await changeRole('member')
 const requestsBefore={s3:edge.calls.length,bigquery:edge.bigQuery.uploads.length,snowflake:edge.snowflake.uploads.length}
 await formats.at(-1).tick()
 assert.deepEqual({s3:edge.calls.length,bigquery:edge.bigQuery.uploads.length,snowflake:edge.snowflake.uploads.length},requestsBefore,'Losing ownership sends nothing to any export destination')
 for(const result of formats)await result.paused()
 const inbox=await doors.call('/api/v1/notifications');assert.equal(inbox.status,200,JSON.stringify(inbox.body));assert.ok(inbox.body.data.items.some(item=>item.title==='Bucket export paused'),'A remaining owner receives the pause in their in-app inbox')

 return {async erasureProbe(send){
  for(const [refusalDestination,control,cause,hasCopies]of [
   ['s3',value=>edge.refuseDelete(value),/S3 delete was refused.*custody is unconfirmed/,()=>edge.objects.size>0],
   ['bigquery',value=>edge.bigQuery.refuseDelete(value),/BigQuery.*custody is unconfirmed/,()=>[...edge.bigQuery.tables.values()].some(rows=>rows.length)],
   ['snowflake',value=>edge.snowflake.refuseDelete(value),/Snowflake.*custody is unconfirmed/,()=>[...edge.snowflake.tables.values()].some(rows=>rows.length)],
  ]){
   const stageStarted=performance.now()
   control(true)
   try{
    const maximum=(await doors.h.db.prepare('SELECT count(*) n FROM warehouse_objects').first()).n+1
    let refused
    for(let step=0;step<maximum;step++){
     refused=await traceErasureBatch({origin:doors.h.origin,refusalDestination,batch:step+1,maxBatches:maximum,stageStarted},send)
     if(refused.status!==200)break
     assert.equal(refused.body.data.value.confirmed,false,'A successful bounded cleanup batch cannot confirm erasure while the provider still refuses')
     assert.equal(await doors.h.db.prepare('SELECT state FROM lifecycle_erasures WHERE id=?').bind(world.leaver.id).first('state'),'pending','Every intermediate batch remains publicly pending')
     assert.ok(hasCopies(),'The refusing destination keeps its managed copies throughout partial cleanup')
    }
    assert.equal(refused.status,503,JSON.stringify(refused.body));assert.match(refused.body.error.message,cause);assert.ok(hasCopies(),'Denied deletion keeps destination copies in custody');assert.equal(await doors.h.db.prepare('SELECT state FROM lifecycle_erasures WHERE id=?').bind(world.leaver.id).first('state'),'pending','Erasure is not confirmed while a destination copy remains')
   }finally{control(false)}
  }
 },async erased(){for(const result of formats)await result.erased();edge.bigQuery.assertEmpty();for(const rows of edge.snowflake.tables.values())assert.equal(rows.length,0,'Snowflake has no exported record copies after confirmed erasure')}}
}

async function exportFormatJourney(doors, world, format, destination, edge, manifestBase) {
 const { h, call, command, commit, ref } = doors
 const provider=destination==='bigquery'?edge.bigQuery:destination==='snowflake'?edge.snowflake:null,access=provider?.access??edge.access
 const currentBucket=()=>destination==='r2'||destination==='bigquery'?h.runtime.getR2Bucket('WAREHOUSE'):Promise.resolve(edge.observeBucket)
 const bucket={async list(options){return (await currentBucket()).list(options)},async get(key){return (await currentBucket()).get(key)}}
 const tag=destination+'-'+format
 const id = createUlid()
 const input = { id, name: 'Analysis export', bases: [LAUNCH_APP_ID], mode: 'incremental', format, destination:destination==='r2'?{kind:'r2'}:provider?.destination??edge.destination,...(destination!=='r2'?{access}:{}), localRule: 'hourly', timezone: 'UTC', version: 0 }
 const list = async () => { const response = await call('/api/v1/warehouse-exports'); assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.data }
 const settings = await list()
 assert.ok(settings.bases.some(base => base.id === LAUNCH_APP_ID), 'An owner can choose the Launch base')
 assert.equal((await command('warehouse.save', { ...input, localRule: '* * * * *' })).status, 400, 'Schedules more frequent than hourly are refused')
 assert.notEqual((await command('warehouse.save', input, [], world.stay.session)).status, 200, 'A non-owner cannot configure an export')
 await commit('warehouse.save', input)
 const saved = (await list()).exports.find(item => item.id === id)
 assert.ok(saved && saved.version > 0, 'Configuration is read back through the settings API')
 assert.equal(saved.format,format,'The requested format is read back through Settings')
 assert.equal(saved.destination.kind,destination)
 if(destination!=='r2'){
  assert.equal(saved.credentialsConfigured,true)
  assert.equal('access'in saved,false,'Destination credentials are write-only')
  const stored=await h.db.prepare('SELECT sealed_json FROM warehouse_exports WHERE id=?').bind(id).first()
  for(const secret of Object.values(access))assert.ok(!stored.sealed_json.includes(secret),'Destination keys are sealed at rest')
  const audits=await h.db.prepare('SELECT changes_json FROM admission_audit WHERE action=?').bind('warehouse.save').all()
  for(const audit of audits.results)for(const change of JSON.parse(audit.changes_json)){
   const after=change.after?.value;if(typeof after==='string'&&after.startsWith('{'))assert.equal('access'in JSON.parse(after),false,'Destination credentials never enter audit changes')
  }
 }

 assert.notEqual((await command('warehouse.save', { ...input, name: 'Stale config' })).status, 200, 'Changing an export requires its current version')

 // Isolate the warehouse's no-change tick from independent shipped automation effects.
 const enabled = (await h.db.prepare('SELECT id,version FROM automations WHERE enabled=1').all()).results
 for (const automation of enabled) await commit('launch.automation.disable', { id: automation.id }, ref('automation', automation))
 const current = async row => h.db.prepare('SELECT id,version FROM campaigns WHERE id=?').bind(row.id).first()
 const edited = await commit('launch.campaign.create', { fields: campaignFields(`WARE-${tag}-EDIT`, 'Warehouse original', world.adminId) })
 const deleted = await commit('launch.campaign.create', { fields: campaignFields(`WARE-${tag}-DELETE`, 'Warehouse deletion', world.adminId) })
 const leaver = await doors.member(world.leaver.id)
 const personal = await commit('launch.campaign.create', { fields: campaignFields(`WARE-${tag}-IDENTITY`, `${leaver.name} archive`, world.leaver.id) }, [], world.leaver.session)
 const runDay = new Date(Date.now() + 86400000)
 runDay.setUTCHours(1, 0, 0, 0)
 let time = runDay.getTime()
 const tick = async () => { const at = new Date(time).toISOString(); time += 3600000; const result = await doors.tick(at); assert.equal(result.outcome, 'ok', `Scheduled export tick failed: ${JSON.stringify({ result, writes: (await h.db.prepare('SELECT id,object_key FROM lifecycle_file_writes').all()).results })}`); return at }
 const restartTick=async()=>{
  const control=destination==='bigquery'?provider:edge,starts=control.uploadStarts,held=control.holdNextPart()
  const at=new Date(time).toISOString();time+=3600000
  const before=(await h.db.prepare('SELECT watermark_json FROM warehouse_exports WHERE id=?').bind(id).first()).watermark_json
  const pending=doors.tick(at).then(result=>({result}),error=>({error}))
  try{
   await held.reached
   const captured=await h.db.prepare('SELECT running_id FROM warehouse_exports WHERE id=?').bind(id).first()
   assert.ok(captured.running_id,'The interrupted scheduled invocation owns a durable run')
   const transfers=(await h.db.prepare('SELECT transfer_json FROM warehouse_objects WHERE export_id=? AND run_id=?').bind(id,captured.running_id).all()).results
   const state=transfers.map(row=>JSON.parse(row.transfer_json)).find(row=>row[destination==='bigquery'?'bigquery':'s3'])
   assert.ok(state,'The upload identity is durable before the first part acknowledgement')
   if(destination==='bigquery')assert.ok(state.bigquery.sealed,'The resumable session capability is sealed')
   await h.restart()
  }finally{held.release()}
  const interrupted=await pending
  assert.ok(interrupted.error||interrupted.result?.outcome!=='ok','The original Worker cannot report a completed export after termination')
  const retained=await h.db.prepare('SELECT running_id,watermark_json FROM warehouse_exports WHERE id=?').bind(id).first()
  assert.ok(retained.running_id,'Worker termination leaves its run available for recovery')
  assert.equal(retained.watermark_json,before,'A transfer cut cannot advance the watermark')
  // Age only the expired invocation's lease/credential; this is a clock fixture,
  // not a production timeout change or a replacement for the scheduled door.
  await h.db.prepare('UPDATE warehouse_exports SET running_started_at=? WHERE id=?').bind(new Date(Date.now()-300001).toISOString(),id).run()
  await h.db.prepare("UPDATE authority_credentials SET expires_at=? WHERE audience='warehouse-internal' AND principal_id=?").bind(Date.now()-1,world.adminId).run()
  await tick()
  assert.equal(control.uploadStarts,starts+1,'A restarted Worker reuses the original multipart/resumable session')
  assert.equal((await h.db.prepare('SELECT running_id FROM warehouse_exports WHERE id=?').bind(id).first()).running_id,null,'Recovered readback releases the run lease')
  const remaining=(await h.db.prepare("SELECT count(*) n FROM warehouse_objects WHERE export_id=? AND transfer_json<>'{}'").bind(id).first()).n
  assert.equal(remaining,0,'Completed readback retires its upload session custody')
  return at
 }
 const keys = async () => { const objects = []; let cursor; do { const page = await bucket.list({ prefix: id + '/', cursor }); objects.push(...page.objects.map(object => object.key)); cursor = page.truncated ? page.cursor : undefined } while (cursor); return objects.sort() }
 const read = async key => { const object = await bucket.get(key); assert.ok(object, `Missing exported object ${key}`); return object.text() }
 const readData = async key => {
  const normalize=async parsed=>{
   if(destination!=='bigquery')return parsed
   let mapping
   for(const manifestKey of (await keys()).filter(key=>key.endsWith('-manifest.json'))){const manifest=JSON.parse(await read(manifestKey));const file=manifest.files.find(file=>file.key===key);if(file){mapping=file.columns;break}}
   assert.ok(mapping,'BigQuery source-field aliases are recorded in the exported manifest')
   assert.equal(new Set(mapping.map(column=>column.fieldId)).size,mapping.length,'Mapped columns retain unique source-field identity')
   for(const column of mapping){assert.ok(parsed.headers.includes(column.column),'The exact uploaded file uses its manifest column alias');assert.match(column.column,/^[A-Za-z_][A-Za-z0-9_]*$/,'Mapped names are valid BigQuery identifiers')}
   return {...parsed,columns:mapping,headers:parsed.headers.map(name=>mapping.find(column=>column.column===name)?.label??name)}
  }
  const object=await bucket.get(key);assert.ok(object,`Missing exported object ${key}`)
  const captured=await object.arrayBuffer()
  if(provider){
   const uploaded=destination==='bigquery'?provider.uploads.find(file=>file.jobId==='cradle_load_'+createHash('sha256').update(key).digest('hex')):provider.uploads.find(file=>file.key===key)
   assert.ok(uploaded,'The destination accepted this exact file identity');assert.ok(Buffer.from(uploaded.bytes).equals(Buffer.from(captured)),'The real provider edge consumed the exact exported file bytes')
  }
  if(format==='csv')return normalize(unpack(new TextDecoder().decode(captured)))
  assert.equal(object.httpMetadata.contentType,'application/vnd.apache.parquet')
  const file=captured,metadata=parquetMetadata(file),headers=metadata.schema.slice(1).map(column=>column.name)
  const records=await parquetReadObjects({file})
  const parsed=await normalize({headers,rows:records.map(record=>headers.map(name=>record[name]===null?'':typeof record[name]==='boolean'?(record[name]?'Yes':'No'):String(record[name])))})
  const numericName=destination==='bigquery'?parsed.columns.find(column=>column.fieldId===launchFieldIds.campaign.health)?.column:parsed.headers.find(name=>name==='Health'||name==='Reported health')
  assert.ok(numericName,'The current readable numeric source field has a Parquet column')
  assert.equal(metadata.schema.find(column=>column.name===numericName)?.type,'DOUBLE','Numeric fields retain DOUBLE type in every destination’s Parquet files')
  return parsed
 }
 const fileAt = (all, at, suffix) => all.find(key => key.startsWith(`${id}/${LAUNCH_APP_ID}/${launchEntities.campaign}/`) && key.endsWith(`${at}-${suffix}.${format}`))
 const rowsById = parsed => new Map(parsed.rows.map(row => [row[parsed.headers.indexOf('_record_id')], row]))
 if(destination==='bigquery'&&format==='csv')edge.bigQuery.loseNextAcknowledgement()
 if(destination==='snowflake'&&format==='csv')edge.snowflake.loseCopyAcknowledgementOnce()
 const fullAt = await tick(), fullKeys = await keys(), fullKey = fileAt(fullKeys, fullAt, 'full')
 assert.ok(fullKey, `The first incremental schedule writes its full baseline: ${JSON.stringify({ fullAt, fullKeys, settings: await list(), stored: await h.db.prepare('SELECT running_id,last_slot FROM warehouse_exports WHERE id=?').bind(id).first() })}`)
 const auditRows=(await h.db.prepare("SELECT * FROM operation_audit WHERE action='warehouse.export' AND app_id=? AND created_at=(SELECT updated_at FROM warehouse_exports WHERE id=?)").bind(LAUNCH_APP_ID,id).all()).results
 assert.equal(auditRows.length,1,'The completed scheduled warehouse export is audited once');assert.equal(auditRows[0].feature,'Warehouse exports');assert.equal(auditRows[0].app_id,LAUNCH_APP_ID)
 const full = await readData(fullKey)
 assert.deepEqual(full.headers.slice(0, 2), ['_record_id', '_operation'])
 assert.ok(rowsById(full).has(edited.id) && rowsById(full).has(deleted.id) && rowsById(full).has(personal.id))
 const fields = Object.values(launchFieldIds.campaign)
 const publicCsv = await call('/api/v1/records/export-csv', { method: 'POST', body: JSON.stringify({ appId: LAUNCH_APP_ID, entityId: launchEntities.campaign, query: { fields, includeArchived: true } }) })
 assert.equal(publicCsv.status, 200, JSON.stringify(publicCsv.body))
 const ordinary = unpack(publicCsv.body.data.csv)
 assert.deepEqual(full.headers.slice(2), ordinary.headers, 'Field order exactly matches the existing CSV export')
 assert.deepEqual(full.rows.map(row => row.slice(2)), ordinary.rows, 'Typed values exactly match the existing CSV export')
 assert.ok(JSON.stringify(full.rows).includes(leaver.name), 'The real bucket contains the person’s values before erasure')
 const manifests = fullKeys.filter(key => key.endsWith('-manifest.json'))
 assert.equal(manifests.length, 1, 'A scheduled run writes one manifest')
 const manifest = JSON.parse(await read(manifests[0]))
 assert.ok(JSON.stringify(manifest).includes('schemaHash'), 'Manifest records the schema hash')
 const manifestTable = manifest.files.find(file => file.key === fullKey)
 assert.equal(manifestTable.rows, full.rows.length, 'Manifest row count matches the read-back table object')
 assert.match(manifestTable.schemaHash, /^[a-f0-9]{64}$/, 'Manifest schema hash is a SHA-256 digest')
 assert.ok(JSON.stringify(manifest).includes('watermarkBefore') && JSON.stringify(manifest).includes('watermarkAfter'), 'Manifest records both watermarks')

 await commit('launch.campaign.patch', { id: edited.id, changes: { name: 'Warehouse changed' } }, ref('campaign', await current(edited)))
 const added = await commit('launch.campaign.create', { fields: campaignFields(`WARE-${tag}-ADD`, 'Warehouse added', world.adminId) })
 const incrementAt = await tick(), incrementKey = fileAt(await keys(), incrementAt, 'incr')
 assert.ok(incrementKey)
 const incremental = await readData(incrementKey), changed = rowsById(incremental)
 assert.deepEqual([...changed.keys()].sort(), [edited.id, added.id].sort(), 'Incremental CSV contains exactly the changed and newly created records')
 for (const row of changed.values()) assert.equal(row[1], 'upsert')
 assert.equal(changed.get(edited.id)[incremental.headers.indexOf('Name')], 'Warehouse changed')
 assert.equal(changed.get(added.id)[incremental.headers.indexOf('Name')], 'Warehouse added')

 await commit('launch.campaign.delete', { id: deleted.id, confirmationCode: `WARE-${tag}-DELETE` }, ref('campaign', await current(deleted)))
 const deletionAt = await tick(), deletionKey = fileAt(await keys(), deletionAt, 'incr')
 assert.ok(deletionKey)
 const tombstones = await readData(deletionKey)
 assert.deepEqual(tombstones.rows.map(row => row.slice(0, 2)), [[deleted.id, 'delete']], 'Deletion is an explicit tombstone, not a disappeared row')
 const beforeIdle = (await keys()).filter(key => key.endsWith('.'+format))
 await tick()
 assert.deepEqual((await keys()).filter(key => key.endsWith('.'+format)), beforeIdle, 'A second tick with no changes writes no data file')

 // One valid record is larger than the old per-transfer budget in either
 // encoding. It crosses the same public write and scheduled export doors.
 const oversizedTags=Array.from({length:500},(_,index)=>`synthetic-cradle-${index} `+'𝄞'.repeat(480))
 const oversized=await commit('launch.campaign.create',{fields:{...campaignFields(`WARE-${tag}-OVERSIZED`,'Warehouse oversized record',world.adminId),tags:oversizedTags}})
 await commit('launch.campaign.patch',{id:oversized.id,changes:{objective:'ä'.repeat(100000)}},ref('campaign',await current(oversized)))
 const oversizedAt=destination==='r2'?await tick():await restartTick(),oversizedManifest=JSON.parse(await read(`${id}/${oversizedAt}-manifest.json`))
 const oversizedFiles=oversizedManifest.files.filter(file=>file.key.includes('/'+launchEntities.campaign+'/'))
 const oversizedRows=(await Promise.all(oversizedFiles.map(file=>readData(file.key)))).flatMap(file=>file.rows)
 assert.equal(oversizedRows.filter(row=>row[0]===oversized.id).length,1,'An oversized record appears once after multipart/resumable readback')
 const oversizedFile=oversizedFiles.find(file=>file.rows===1)
 assert.ok(oversizedFile,'An oversized record remains a complete logical file')
 const oversizedObject=await bucket.get(oversizedFile.key),oversizedBytes=await oversizedObject.arrayBuffer()
 assert.ok(oversizedBytes.byteLength>1048576,'The independently read file exceeds the former transfer budget')
 const oversizedParsed=await readData(oversizedFile.key),oversizedRow=oversizedParsed.rows.find(row=>row[0]===oversized.id)
 assert.ok(oversizedRow);assert.equal(oversizedRow[oversizedParsed.headers.indexOf('Objective')],'ä'.repeat(100000))
 assert.ok(oversizedRow[oversizedParsed.headers.indexOf('Tags')].includes(oversizedTags.at(-1)),'The last large multi-value cell is complete')
 if(destination==='r2'){const at=new Date(time).toISOString();time+=3600000;await warehouseR2Restart(doors,{id,record:oversized,originalKey:oversizedFile.key,format,at,resume:tick})}
 const oversizedKeys=(await keys()).filter(key=>key.endsWith('.'+format)).sort()
 const stable=(await h.db.prepare('SELECT watermark_json FROM warehouse_exports WHERE id=?').bind(id).first()).watermark_json
 await tick()
 assert.deepEqual((await keys()).filter(key=>key.endsWith('.'+format)).sort(),oversizedKeys,'No-change restart writes no duplicate oversized file')
 assert.ok(stable.includes(oversized.id),'Only verified complete bytes enter the committed watermark')
 await commit('launch.campaign.delete',{id:oversized.id,confirmationCode:`WARE-${tag}-OVERSIZED`},ref('campaign',await current(oversized)))
 await tick()

 if(destination==='s3'){
  const wide=[]
  for(let index=0;index<12;index++)wide.push(await commit('launch.campaign.create',{fields:{...campaignFields(`WARE-${tag}-WIDE-${index}`,'Warehouse partition '+index,world.adminId),objective:`synthetic-cradle-${index} `+'ä'.repeat(50000)}}))
  const splitAt=await tick(),splitManifest=JSON.parse(await read(`${id}/${splitAt}-manifest.json`)),parts=splitManifest.files.filter(file=>file.key.includes('/'+launchEntities.campaign+'/'))
  assert.ok(parts.length>1,'Large exports are partitioned into complete files rather than truncated')
  const all=(await Promise.all(parts.map(file=>readData(file.key)))).flatMap(file=>file.rows)
  assert.deepEqual(all.map(row=>row[0]).sort(),wide.map(row=>row.id).sort(),'Every large record appears exactly once across read-back parts')
  for(const row of wide)await commit('launch.campaign.delete',{id:row.id,confirmationCode:`WARE-${tag}-WIDE-${wide.indexOf(row)}`},ref('campaign',await current(row)))
 }

 // Fixture policy changes use the same durable policy rows as the authority suite;
 // the export itself still runs through the scheduled Worker with current policy.
 const policy = await h.db.prepare('SELECT p.* FROM authority_policies p JOIN authority_memberships m ON m.policy_id=p.id WHERE m.principal_id=? AND m.app_id=?').bind(world.adminId, LAUNCH_APP_ID).first()
 const rules = JSON.parse(policy.rules_json)
 const narrowed = rules.map(rule => rule.entityId === launchEntities.campaign ? { ...rule, rows: { kind: 'condition', fieldId: launchFieldIds.campaign.code, op: 'eq', value: `WARE-${tag}-EDIT` }, readableFields: rule.readableFields.filter(field => field !== launchFieldIds.campaign.objective) } : rule)
 try {
  await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(JSON.stringify(narrowed), policy.id).run()
  const config = (await list()).exports.find(item => item.id === id)
  await commit('warehouse.save', { ...input, version: config.version, mode: 'full' })
  const narrowAt = await tick(), narrowKey = fileAt(await keys(), narrowAt, 'full')
  assert.ok(narrowKey)
  const projected = await readData(narrowKey)
  assert.deepEqual(projected.rows.map(row => row[0]), [edited.id], 'A narrowed owner exports only currently readable records')
  assert.ok(!projected.headers.includes('Objective') && !JSON.stringify(projected.rows).includes('Private analysis note'), 'A redacted field stays redacted in the object')
  const narrowManifest = await read(`${id}/${narrowAt}-manifest.json`)
  for (const hiddenId of [added.id, personal.id]) assert.ok(!narrowManifest.includes(hiddenId), 'The narrowed manifest exposes no hidden record identifiers')
 } finally {
  await h.db.prepare('UPDATE authority_policies SET rules_json=?,version=version+1 WHERE id=?').bind(policy.rules_json, policy.id).run()
 }
 // The identity copy stays owned by the removed person, so the shared erasure
 // custody path scrubs its source row and deletes the exported objects.
 await commit('launch.campaign.archive', { id: personal.id }, ref('campaign', await current(personal)))
 for (const automation of enabled) { const row = await h.db.prepare('SELECT id,version FROM automations WHERE id=?').bind(automation.id).first(); await commit('launch.automation.enable', { id: row.id }, ref('automation', row)) }
 const second = { ...input, id: createUlid(), name: 'Removed export' }
 await commit('warehouse.save', second)
 const removable = (await list()).exports.find(item => item.id === second.id)
 await commit('warehouse.remove', { id: second.id, version: removable.version })
 assert.ok(!(await list()).exports.some(item => item.id === second.id), 'Removing an export removes it from settings')
 const wake=await(await h.runtime.getWorker()).queue('cradle-work',[{id:'warehouse-wake',timestamp:Date.now(),attempts:1,body:{kind:'cradle.warehouse.wake.v1'}}])
 assert.equal(wake.outcome,'ok','The existing work queue wakes due exports without carrying authority')
 const audit = (await h.db.prepare("SELECT action FROM admission_audit WHERE action IN ('warehouse.save','warehouse.remove')").all()).results
 assert.ok(audit.filter(row => row.action === 'warehouse.save').length >= 3 && audit.some(row => row.action === 'warehouse.remove'), 'Creating, changing and removing exports are audited')
 const finished=(await list()).exports.find(item=>item.id===id)
 await commit('warehouse.remove',{id,version:finished.version})
 const manifestId=createUlid()
 await commit('warehouse.save',{...input,id:manifestId,name:'Portable schema manifest',bases:manifestBase.appIds,mode:'full'})
 const manifestAt=await tick()
 const manifestKey=`${manifestId}/${manifestAt}-manifest.json`,manifestObject=await bucket.get(manifestKey);assert.ok(manifestObject)
 const manifestBody=await manifestObject.text()
 assert.ok(Buffer.byteLength(manifestBody)>1048576,'A scheduled manifest above the old transfer budget exports and reads back intact')
 const largeManifest = JSON.parse(manifestBody)
 for(const table of manifestBase.tables){
  const file=largeManifest.files.find(file=>file.key.includes('/'+table.id+'/'))
  assert.ok(file,'Every empty wide table has a full-baseline schema file')
  const object=await bucket.get(file.key);assert.ok(object)
  const captured=await object.arrayBuffer()
  assert.equal(createHash('sha256').update(Buffer.from(captured)).digest('hex'),file.sha256,'Every manifest file checksum matches independently read bytes')
  const headers=format==='csv'?unpack(new TextDecoder().decode(captured)).headers:parquetMetadata(captured).schema.slice(1).map(column=>column.name)
  assert.deepEqual(headers,['_record_id','_operation',...file.columns.map(column=>column.column)],'Every wide file carries the exact output columns in its oversized manifest')
  if(provider){const upload=destination==='bigquery'?provider.uploads.find(value=>value.jobId==='cradle_load_'+createHash('sha256').update(file.key).digest('hex')):provider.uploads.find(value=>value.key===file.key);assert.ok(upload);assert.ok(Buffer.from(upload.bytes).equals(Buffer.from(captured)),'The remote provider accepted every exact file of the oversized manifest')}
  assert.deepEqual(file.columns.map(column=>({fieldId:column.fieldId,label:column.label})),table.fields.map(field=>({fieldId:field.id,label:field.label})),'The oversized manifest preserves every exact source field identity and Unicode label')
 }
 const manifestFinished=(await list()).exports.find(item=>item.id===manifestId)
 await commit('warehouse.remove',{id:manifestId,version:manifestFinished.version})
 const pausedId=createUlid()
 return {tick,async ownerProbe(session){await commit('warehouse.save',{...input,bases:[LAUNCH_APP_ID],id:pausedId,name:'Owner-loss probe'},[],session)},async paused(){const paused=(await list()).exports.find(item=>item.id===pausedId);assert.equal(paused.state,'paused','Losing ownership pauses the configuring owner’s export');await commit('warehouse.remove',{id:paused.id,version:paused.version})},async erased() { assert.deepEqual(await keys(), [], 'Erasure confirmation leaves no managed warehouse objects containing the person’s values');assert.equal((await bucket.list({prefix:manifestId+'/'})).objects.length,0,'Erasure retires the oversized manifest and its schema files') } }
}
