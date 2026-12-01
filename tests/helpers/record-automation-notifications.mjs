import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {baseHttpSession} from './base-http-session.mjs'
import {userAutomationRuntime} from './user-automation-runtime.mjs'

export async function verifyRecordAutomationNotifications(){
 const h=await userAutomationRuntime(0,{testClock:true})
 try{
  const ownerEmail='import-owner@example.test'
  const collaborators=`/api/v1/records/bases/${h.appId}/collaborators`
  const command=(input,expected=[])=>({
   method:'POST',body:{commandId:createUlid(),input,expected},
  })
  async function recipient(label,role='read-only'){
   const email=`notify-${label}@example.test`,baseId=createUlid()
   await h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member','active',?)")
    .bind(baseId,email,label,Date.now()).run()
   const session=await baseHttpSession(h.origin,email)
   const {id}=await h.db.prepare('SELECT principal_id AS id FROM cradle_base_operators WHERE base_id=?')
    .bind(baseId).first()
   await h.request(collaborators,{method:'POST',body:{commandId:createUlid(),principalId:id,role,version:0}})
   return {cookie:session.cookie,csrfToken:session.csrfToken,id}
  }
  async function as(recipient,route,request={},status=200,now){
   const response=await fetch(h.origin+route,{
    method:request.method,headers:{cookie:recipient.cookie,origin:h.origin,'content-type':'application/json','x-csrf-token':recipient.csrfToken,...(now===undefined?{}:{'x-cradle-test-now':String(now)})},
    ...(request.body?{body:JSON.stringify(request.body)}:{}),
   })
   assert.equal(response.status,status,`${route}: ${await response.clone().text()}`)
   return (await response.json()).data
  }
  const muted=await recipient('muted'),revoked=await recipient('revoked'),other=await recipient('other','commenter')
  const settings=(await h.request('/api/v1/settings')).data
  assert.deepEqual(settings.quietHours,{start:'18:00',end:'08:00'})
  await h.request('/api/v1/commands/settings.update',command({
   version:settings.version,changes:{timezone:'UTC'},
  }))
  const prefs=await as(muted,'/api/v1/preferences')
  await as(muted,'/api/v1/commands/preferences.update',command({
   version:prefs.version,preferences:{mutedKinds:['record-automation'],timezone:null,
    digestEnabled:prefs.digestEnabled,progressEnabled:prefs.progressEnabled},
  }))

  // Fix event time at 22:00 UTC on the first night after fixture setup, while
  // keeping the installation's actual approval and session lifetimes in force.
  const now=new Date(),night=new Date(now)
  night.setUTCHours(22,0,0,0)
  if(night<=now)night.setUTCDate(night.getUTCDate()+1)
  const morning=+night+10*3600000
  const start=(await h.mailMessages()).length
  const mail=async()=>(await h.mailMessages()).slice(start)
  const title='Review this new record'
  const saved=(await h.request('/api/user-automations',{method:'POST',status:201,body:{
   commandId:createUlid(),expiresAt:new Date(+night+86400000).toISOString(),
   definition:{name:'Notify about new records',appId:h.appId,entityId:h.entityId,event:'created',enabled:true,
    actions:[h.operator,muted.id,revoked.id].map(operatorId=>({kind:'notify',operatorId,title}))},
  }})).data.result.value

  const records=[]
  for(const [index,name] of ['Withdrawn record','First retained record','Second retained record'].entries()){
   const {commandId,record}=await h.create(name)
   await h.tick(commandId,+night+index*60000)
   records.push(record)
  }
  const inbox=async person=>{
   const data=person?await as(person,'/api/v1/notifications'):(await h.request('/api/v1/notifications')).data
   return data.items.filter(item=>item.kind==='record-automation')
  }
  const ownerInbox=await inbox()
  const ids=records.map(record=>record.id)
  assert.deepEqual(ownerInbox.map(item=>item.subject.id).sort(),[...ids].sort())
  assert.ok(ownerInbox.every(item=>item.title===title&&item.readAt===null&&item.deliveryState==='held'&&
   item.subject.href===`/app/records/${h.appId}/${h.entityId}/${item.subject.id}`))
  const mutedInbox=await inbox(muted)
  assert.deepEqual(mutedInbox.map(item=>item.subject.id).sort(),[...ids].sort())
  assert.ok(mutedInbox.every(item=>!ownerInbox.some(notice=>notice.id===item.id)))
  assert.deepEqual(await inbox(other),[])
  await as(other,'/api/v1/commands/notification.read',command({notificationId:mutedInbox[0].id}),404)
  const inboxPage=await fetch(h.origin+'/app/notifications',{headers:{cookie:muted.cookie}})
  assert.equal(inboxPage.status,200)
  assert.match(await inboxPage.text(),/Notification preferences/)
  await as(muted,'/api/v1/commands/notification.read',command({notificationId:mutedInbox[0].id}))
  assert.ok((await inbox(muted)).find(item=>item.id===mutedInbox[0].id).readAt)
  assert.ok((await inbox()).every(item=>item.readAt===null))
  assert.ok((await inbox(muted)).every(item=>item.deliveryState==='muted'))
  assert.deepEqual((await inbox(revoked)).map(item=>item.subject.id).sort(),[...ids].sort())
  // Simulate an inbox row carried forward from the earlier inbox-only release.
  const oldNotice=ownerInbox.find(item=>item.subject.id===records[1].id)
  await h.db.prepare('DELETE FROM channel_deliveries WHERE notification_id=?').bind(oldNotice.id).run()
  const update=(await h.request('/api/user-automations',{method:'POST',status:201,body:{
   commandId:createUlid(),expiresAt:new Date(+night+86400000).toISOString(),
   definition:{name:'Notify about updated records',appId:h.appId,entityId:h.entityId,event:'updated',enabled:true,
    actions:[{kind:'notify',operatorId:h.operator,title}]},
  }})).data.result.value
  for(const [index,record] of records.slice(1).entries()){
   const commandId=createUlid()
   await h.patch(record,{[h.statusId]:'Reviewed'},undefined,commandId)
   await h.tick(commandId,+night+(index+3)*60000)
  }
  const updatedInbox=await inbox()
  assert.deepEqual(updatedInbox.map(item=>item.id).sort(),ownerInbox.map(item=>item.id).sort(),'Unread notices are reused')
  assert.ok(updatedInbox.every(item=>item.deliveryState==='held'),'An older inbox-only notice gets a delivery from its new event')
  const updateRuns=(await h.request(`/api/user-automations/${update.id}/runs`)).data.runs
  assert.equal(updateRuns.length,2)
  assert.ok(updateRuns.every(run=>run.state==='Complete'))
  const runs=(await h.request(`/api/user-automations/${saved.id}/runs`)).data.runs
  assert.equal(runs.length,3)
  assert.ok(runs.every(run=>run.state==='Complete'&&run.actions.every(action=>action.state==='Complete')))
  assert.deepEqual(await mail(),[])

  // Exercise current row visibility and losing base membership independently.
  const removed=records[0]
  await as(other,'/api/v1/commands/comment.add',command({
   subject:removed.ref,body:'A mention for the owner',mentions:[h.operator],
  },[{ref:removed.ref,version:removed.version}]),200,+night+5*60000)
  const mention=(await h.request('/api/v1/notifications')).data.items.find(item=>item.kind==='comment-mentioned')
  assert.equal(mention.deliveryState,'held')
  await h.request('/api/v1/commands/record.delete',command({ref:removed.ref,confirmation:removed.id},[
   {ref:removed.ref,version:removed.version},
  ]))
  await h.db.prepare("UPDATE authority_memberships SET state='removed',version=version+1 WHERE app_id=? AND principal_id=?")
   .bind(h.appId,revoked.id).run()
  const unavailable=(await inbox()).find(item=>item.id===ownerInbox.find(item=>item.subject.id===removed.id).id)
  assert.equal(unavailable.title,'Notification unavailable')
  assert.equal(unavailable.subject.href,undefined)
  const unavailableMention=(await h.request('/api/v1/notifications')).data.items.find(item=>item.id===mention.id)
  assert.equal(unavailableMention.title,'Notification unavailable')
  assert.equal(unavailableMention.deliveryState,'held','The unavailable mention still shares the next release window')
  const revokedInbox=await inbox(revoked)
  assert.equal(revokedInbox.length,3)
  assert.ok(revokedInbox.every(item=>item.title==='Notification unavailable'&&!item.subject.href))

  await h.restart()
  const worker=await h.runtime.getWorker()
  const tick=scheduledTime=>worker.scheduled({scheduledTime,cron:'* * * * *'})
  await tick(+morning-1)
  assert.deepEqual(await mail(),[],'No provider requests before 08:00')
  await tick(+morning)
  const messages=await mail()
  assert.equal(messages.length,1,'Only the still-authorized, unmuted operator receives a message')
  const [message]=messages
  assert.deepEqual(message.personalizations.flatMap(group=>group.to.map(person=>person.email)),[ownerEmail])
  assert.equal(message.from.email,'auth@localhost.test')
  assert.equal(message.subject,'Your Cradle notifications')
  assert.equal(message.content.find(part=>part.type==='text/plain').value,
   Array(2).fill(`${title}\nOpen the record to review this automation.`).join('\n\n'),
   'The grouped mail contains just the two records the operator can still read')
  const accepted=(await inbox()).filter(item=>item.deliveryState==='accepted')
  assert.deepEqual(new Set(accepted.map(item=>item.subject.id)),new Set(ids.slice(1)))
  await tick(+morning+60000)
  assert.equal((await mail()).length,1,'A repeated tick cannot resend the group')
 }finally{await h.close()}
}
