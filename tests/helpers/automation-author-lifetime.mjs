import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {baseHttpSession} from './base-http-session.mjs'
import {userAutomationRuntime} from './user-automation-runtime.mjs'

export async function automationAuthorLifetime(){
 const h=await userAutomationRuntime(0,{testClock:'scheduled',automaticQueues:false})
 try{
  const email='automation-creator@example.test',id=createUlid()
  await h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member','active',?)")
   .bind(id,email,'Warehouse creator',Date.now()).run()
  const creator=await baseHttpSession(h.origin,email)
  const principal=await h.db.prepare('SELECT principal_id FROM cradle_base_operators WHERE base_id=?').bind(id).first('principal_id')
  assert.ok(principal)
  const collaborators=`/api/v1/records/bases/${h.appId}/collaborators`
  const roleChange=(role,version)=>({commandId:createUlid(),principalId:principal,role,version})
  await h.request(collaborators,{method:'POST',body:roleChange('creator',0)})

  const start=Date.now(),day=n=>start+n*86400000
  const definition={name:'New order → notify warehouse',appId:h.appId,entityId:h.entityId,event:'created',enabled:true,
   actions:[{kind:'notify',operatorId:h.operator,title:'New warehouse order'},{kind:'update',fieldId:h.statusId,value:'notified'}]}
  const atTime=now=>(url,options)=>fetch(url,{...options,headers:{...options.headers,'x-cradle-test-now':String(now)}})
  async function request(session,now,route,{body,status=200}={}){
   const response=await atTime(now)(h.origin+route,{method:body?'POST':'GET',headers:{cookie:session.cookie,
    ...(body?{origin:h.origin,'content-type':'application/json','x-csrf-token':session.csrfToken}:{})},
    ...(body?{body:JSON.stringify(body)}:{})})
   const result=await response.json()
   assert.equal(response.status,status,`${route}: ${result.error?.code??''} ${result.error?.message??''}`)
   return result.data
  }
  const asCreator=(route,options)=>request(creator,start,route,options)
  const route='/api/user-automations'
  const save={commandId:createUlid(start),definition}
  const automation=(await asCreator(route,{body:save,status:201})).result.value
  assert.equal((await asCreator(route,{body:save,status:201})).result.value.id,automation.id)
  const bounded=(await asCreator(route,{status:201,body:{commandId:createUlid(start),expiresAt:new Date(day(1)).toISOString(),
   definition:{...definition,name:'One-day warehouse approval',actions:definition.actions.slice(0,1)}}})).result.value
  const list=async()=> (await asCreator(`${route}?appId=${h.appId}`)).automations
  const saved=(await list()).find(row=>row.id===automation.id)
  assert.equal(saved.expiresAt,null)
  assert.equal(saved.definition.enabled,true)
  assert.equal(saved.canEdit,true)
  assert.equal((await list()).find(row=>row.id===bounded.id).expiresAt,new Date(day(1)).toISOString())

  const history=async(id=automation.id)=>(await h.request(`${route}/${id}/runs`)).data.runs
  const tick=async n=>{
   const worker=await h.runtime.getWorker(),result=await worker.scheduled({cron:'* * * * *',scheduledTime:day(n)})
   assert.equal(result.outcome,'ok')
  }
  const record=id=>h.request(`/api/v1/apps/${h.appId}/entities/${h.entityId}/records/${id}`).then(body=>body.data.record)
  const notifications=async run=>await h.db.prepare('SELECT count(*) FROM channel_events WHERE event_id IN (SELECT id FROM launch_automation_actions WHERE run_id=?)')
   .bind(run.id).first('count(*)')
  const createOrder=async(owner,n,name)=>{
   const commandId=createUlid(day(n))
   const result=await request(owner,day(n),'/api/v1/commands/record.create',{body:{commandId,
    expected:[{ref:{appId:h.appId,entityId:'00000000000000000000000001',recordId:h.entityId},version:h.entity.version}],
    input:{appId:h.appId,entityId:h.entityId,values:{[h.nameId]:name}}}})
   assert.equal(result.state,'committed')
   return {commandId,record:result.value}
  }
  let owner
  for(const n of [31,91]){
   owner=await baseHttpSession(h.origin,'import-owner@example.test',atTime(day(n)))
   const {record:order}=await createOrder(owner,n,`Warehouse order on day ${n}`)
   await tick(n)
   await tick(n)
   const runs=(await history()).filter(run=>run.recordId===order.id)
   assert.equal(runs.length,1)
   const [run]=runs
   assert.equal(run.state,'Complete')
   assert.equal(run.finishedAt,new Date(day(n)).toISOString())
   assert.deepEqual(run.actions.map(action=>action.state),['Complete','Complete'])
   assert.equal(await notifications(run),1)
   assert.equal((await record(order.id)).fields[h.statusId].value,'notified')
   const expired=(await history(bounded.id)).find(run=>run.recordId===order.id)
   assert.equal(expired.state,'Cancelled')
   assert.equal(await notifications(expired),0)
  }

  const queued=await createOrder(owner,91,'Order queued before demotion')
  assert.ok(await h.db.prepare("SELECT 1 FROM record_automation_events WHERE command_id=? AND state='pending'").bind(queued.commandId).first())
  const currentCreator=await baseHttpSession(h.origin,email,atTime(day(91)))
  await request(owner,day(91),collaborators,{body:roleChange('editor',1)})
  await request(currentCreator,day(91),route,{status:403,body:{commandId:createUlid(),definition}})
  await request(currentCreator,day(91),route,{status:403,body:{commandId:createUlid(),id:automation.id,version:automation.version,definition}})
  const fresh=await createOrder(owner,91,'Order created after demotion')
  await tick(91)
  const runs=await history()
  for(const order of [queued.record,fresh.record]){
   const run=runs.find(run=>run.recordId===order.id)
   assert.equal(run.state,'Cancelled')
   assert.equal(run.errorCode,'grant_revoked')
   assert.ok(run.actions.every(action=>action.state==='Pending'))
   assert.equal(await notifications(run),0)
   const unchanged=await record(order.id)
   assert.deepEqual(unchanged.fields,order.fields)
   assert.equal(unchanged.version,order.version)
  }
  const stopped=(await h.request(`${route}/${automation.id}/disable`,{method:'POST',body:{commandId:createUlid(),version:automation.version}})).data
  assert.equal(stopped.result.value.enabled,false)
 }finally{await h.close()}
}
