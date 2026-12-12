import assert from 'node:assert/strict'
import {withRerEmittedWorker} from './rer-emitted-worker.mjs'
import {bindings} from './rer-data-fixture.mjs'
import {retentionRows} from './rer-retention.mjs'
/** Exercise the emitted scheduled handler on old retained records, with no network. */
export async function retainedThroughClock(copy,port){
 const inventory=await retentionRows(copy.source,'before-aged-scheduled-tick'),old='2000-01-01T00:00:00.000Z'
 const aged=await bindings(copy.source,async({DB})=>{
  const result=[]
  for(const table of inventory.filter(row=>row.rows&&row.retentionStore)){
   const column=(await DB.prepare('PRAGMA table_xinfo("'+table.table+'")').all()).results.find(column=>column.name==='created_at')
   if(!column){result.push({table:table.table,coverage:'no-created-at-clock-unexercised'});continue}
   const value=/INT/.test(column.type)?Date.parse(old):old
   await DB.prepare('UPDATE "'+table.table+'" SET created_at=?').bind(value).run()
   result.push({table:table.table,rows:table.rows,value})
  }
  return result
 })
 const {tick,externalCalls}=await withRerEmittedWorker(copy,'http://127.0.0.1:'+port,async(runtime,probe)=>{
  const worker=await runtime.getWorker()
  // Launch issues one-minute permits from the scheduled clock, but admission
  // checks wall time. Use the next :30, outside hourly Sheets sync, even when
  // this fixture finishes after half past the hour.
  const now=Date.now(),tick=new Date(now)
  tick.setUTCMinutes(30,0,0)
  if(tick.getTime()<=now)tick.setUTCHours(tick.getUTCHours()+1)
  assert.ok(tick.getTime()>now && tick.getUTCMinutes()===30)
  console.log('RETENTION_TICK '+JSON.stringify({now:new Date(now).toISOString(),scheduled:tick.toISOString()}))
  const result=await worker.scheduled({cron:'* * * * *',scheduledTime:tick.getTime()})
  assert.equal(result.outcome,'ok')
  return {tick,externalCalls:probe.externalCalls}
 })
 await bindings(copy.source,async({DB})=>{for(const row of aged)if(row.rows!==undefined)assert.equal((await DB.prepare('SELECT count(*) n FROM "'+row.table+'" WHERE created_at=?').bind(row.value).first()).n,row.rows,'Aged retained rows survive scheduled tick: '+row.table)})
 console.log('RETENTION_CLOCK '+JSON.stringify({clock:tick.toISOString(),agedTo:old,externalCalls,tables:aged.map(({value,...row})=>row)}))
 await retentionRows(copy.source,'after-aged-scheduled-tick')
}
