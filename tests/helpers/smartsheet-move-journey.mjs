import assert from 'node:assert/strict'
import {checkSmartsheetSources} from './smartsheet-source-checks.mjs'
import {smartsheetReviewJourney} from './smartsheet-review-journey.mjs'
import {browserCookies} from './session-cookies.mjs'
import {fileURLToPath} from 'node:url'
import {readFile} from 'node:fs/promises'
import {recordsImportBrowserRuntime} from './records-import-browser-runtime.mjs'
import {baseHttpSession} from './base-http-session.mjs'
import {planSmartsheetMove,applySmartsheetMove} from '../../scripts/move-smartsheet.mjs'

export const fixture=fileURLToPath(new URL('../fixtures/smartsheet/meridian.smartsheet.json',import.meta.url))
export const baseName='Meridian Field Services'
const prefix='/api/v1/records/base-import'
export async function sessionRequest(origin,cookie){
 const response=await fetch(origin+'/auth/csrf',{headers:{cookie}})
 assert.equal(response.status,200)
 const {csrfToken}=await response.json()
 return (path,init={})=>{
  const headers=new Headers(init.headers)
  headers.set('cookie',cookie);headers.set('origin',origin);headers.set('x-csrf-token',csrfToken)
  return fetch(origin+path,{...init,headers,redirect:'manual'})
 }
}
async function data(request,path,init){
 const response=await request(path,init),body=await response.json()
 assert.equal(response.status,200,body.error?.message??path)
 return body.data
}
const decisions=(items)=>[items.length,items.filter(item=>item.state==='carried').length,items.filter(item=>item.state==='not-carried').length]

export async function smartsheetMoveJourney(browser){
 checkSmartsheetSources()
 await smartsheetReviewJourney(sessionRequest)
 const runtime=await recordsImportBrowserRuntime(0,{owner:{email:'owner@example.com',name:'María Chen',workspace:baseName,timezone:'America/Los_Angeles'}})
 try{
  const request=await sessionRequest(runtime.origin,runtime.cookie)
  const local=[...await runtime.mailMessages()].length
  const snapshot=async()=>{
   const count=table=>runtime.db.prepare('SELECT COUNT(*) n FROM '+table).first('n')
   return Promise.all(['manual_record_bases','ik_jobs','record_import_reviews','oa_operators','oa_tokens','authority_memberships','manual_base_roles','smartsheet_people_receipts'].map(count))
  }
  const initialCounts=await snapshot()
  const start=performance.now(),timings={}
  const mark=stage=>{timings[stage]=Math.round(performance.now()-start);if(process.env.CRADLE_FIXTURE_PROGRESS)console.log('SMARTSHEET_STAGE',stage,timings[stage])}
  const plan=await planSmartsheetMove(request,fixture,baseName);mark('dry run')
  assert.deepEqual(await snapshot(),initialCounts,'Preview creates no review, job, record, operator or credential')
  assert.deepEqual(plan.preview.report.tables.map(table=>[table.rowsRead,table.created,table.rejected]),[[176,176,0],[96,96,0],[48,48,0]])
  assert.equal(plan.preview.acknowledgmentRequired,true)
  const source=JSON.parse(await readFile(fixture,'utf8'),(key,value,token)=>
   typeof value==='number'&&(key==='id'||key.endsWith('Id'))?token.source:value)
  const bad=structuredClone(source);bad.sheets[0].totalRowCount++
  const form=new FormData()
  form.set('files',new File([JSON.stringify(bad)],'incomplete.smartsheet.json'))
  form.set('options',JSON.stringify({name:baseName}))
  assert.equal((await request(prefix+'/preview',{method:'POST',body:form})).status,400)
  const metadataOnly=structuredClone(source)
  delete metadataOnly.sheets[0].rows[0].discussions[0].comments
  form.set('files',new File([JSON.stringify(metadataOnly)],'discussion-counts.smartsheet.json'))
  const counted=await data(request,prefix+'/preview',{method:'POST',body:form})
  const commentLoss=counted.report.smartsheet.omissions.find(item=>item.kind==='comments')
  assert.equal(commentLoss.count,2,'The real sheet response can expose a discussion count without its comments')
  assert.equal(commentLoss.id,'5800000000000002')
  assert.deepEqual(await snapshot(),initialCounts)
  const approval={acceptLoss:true,acceptActivePeople:true,signal:AbortSignal.timeout(240000),onStage:mark}
  const {job,people,receipt}=await applySmartsheetMove(request,plan,approval)
  assert.equal(job.state,'completed')
  assert.equal(receipt.reconciliation.ok,true)
  assert.deepEqual(decisions(people.people),[55,52,3])
  assert.deepEqual(decisions(people.shares),[153,147,6])
  assert.ok(people.shares.filter(share=>share.state==='not-carried').every(share=>share.reason))
  assert.deepEqual(receipt.smartsheetPeople,people)
  const losses=Object.groupBy(receipt.smartsheet.omissions,item=>item.kind)
  assert.deepEqual(Object.fromEntries(Object.entries(losses).map(([kind,items])=>[kind,items.length])),
   {contactFieldBindings:3,writerFieldBindings:3,attachments:1,discussions:1,comments:2,hyperlinks:1,liveCellSync:2,dependencyScheduling:3,cellLinks:1,formulas:1})
  assert.equal((await runtime.mailMessages()).length,local,'Import emitted no provider mail')
  const after=await snapshot()
  assert.equal(after[3]-initialCounts[3],51,'51 new people plus the existing owner')
  assert.equal(after[4],initialCounts[4],'No mail, magic or invitation tokens were issued during import')
  assert.equal(await runtime.db.prepare("SELECT COUNT(*) n FROM oa_operators WHERE email LIKE '%@example.com' AND status='active'").first('n'),52)
  assert.equal(await runtime.db.prepare('SELECT COUNT(*) n FROM manual_base_roles WHERE app_id=?').bind(job.destination).first('n'),48)
  const again=await applySmartsheetMove(request,await planSmartsheetMove(request,fixture,baseName),{...approval,onStage:()=>{}})
  assert.equal(again.job.id,job.id)
  assert.deepEqual(again.people,people)
  assert.deepEqual(await snapshot(),after,'A fresh upload changes no review, record job, person, role or token')
  assert.equal((await runtime.mailMessages()).length,local,'Replay emitted no provider mail')
  const mapResponse=await request(prefix+'/jobs/'+job.id+'/source-record-map.json')
  assert.equal(mapResponse.status,200)
  const map=(await mapResponse.json()).records
  assert.equal(map.length,320)
  assert.ok(map.some(item=>item.sourceRecordId==='98765432109876543'),'Unsafe source integer IDs keep their exact digits')
  assert.ok(people.people.some(item=>item.id==='48569348493401207'))
  assert.equal(new Set(map.map(item=>item.recordId)).size,320)

  // The QA viewer signs in against the local sink after the no-mail assertion.
  const viewer=source.users.data[1],viewerSession=await baseHttpSession(runtime.origin,viewer.email)
  const customer=await sessionRequest(runtime.origin,viewerSession.cookie)
  const customerMembership=await data(customer,'/api/v1/apps')
  assert.ok(customerMembership.items.some(app=>app.id===job.destination))
  assert.equal((await customer(prefix+'/jobs/'+job.id+'/receipt.json')).status,404)
  for(const sheet of source.sheets){
   const entries=map.filter(item=>item.sourceTableId===String(sheet.id))
   const recordIds=new Map(entries.map(item=>[item.sourceRecordId,item.recordId]))
   const entityId=entries[0].entityId,table=plan.preview.schemaDraft.tables.find(table=>table.id===entityId)
   const fields=new Map(table.fields.map(field=>[field.label,field]))
   for(const reader of [request,customer]){
    const native=await data(reader,`/api/v1/apps/${job.destination}/entities/${entityId}/query`,{
     method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({limit:200,sort:[{fieldId:fields.get('Smartsheet row number').id,direction:'asc'}]}),
    })
    assert.equal(native.total.value,sheet.rows.length)
    assert.equal(native.items.length,sheet.rows.length)
    const records=new Map(native.items.map(record=>[record.id,record]))
    for(const row of sheet.rows){
     const record=records.get(recordIds.get(row.id))
     assert.ok(record,row.id)
     for(const cell of row.cells){
      const column=sheet.columns.find(column=>column.id===cell.columnId),field=fields.get(column.title)
      const actual=record.fields[field.id]
      assert.equal(actual.state,'value')
      const expected=column.type==='MULTI_PICKLIST'?cell.objectValue.values.map(label=>field.options.find(option=>option.label===label).id):
       column.type==='CONTACT_LIST'&&cell.displayValue?`${cell.displayValue} <${cell.value}>`:
       field.type==='number'?String(cell.value):field.type==='select'?field.options.find(option=>option.label===cell.value).id:cell.value??null
      assert.deepEqual(actual.value,expected,`${sheet.name}, row ${row.rowNumber}, ${column.title}`)
     }
     assert.equal(record.createdAt,new Date(row.createdAt).toISOString())
     assert.equal(record.updatedAt,new Date(row.modifiedAt).toISOString())
    }
   }
  }
  const samples=[[0,0],[0,1],[0,2],[1,3],[2,0]]
  for(const [sheetIndex,rowIndex] of samples){
   const sheet=source.sheets[sheetIndex],row=sheet.rows[rowIndex],entry=map.find(item=>item.sourceTableId===String(sheet.id)&&item.sourceRecordId===String(row.id))
   const path=`/api/v1/apps/${entry.appId}/entities/${entry.entityId}`
   const table=await data(request,path)
   const ownerRecord=(await data(request,path+'/records/'+entry.recordId)).record
   const viewerRecord=(await data(customer,path+'/records/'+entry.recordId)).record
   assert.deepEqual(viewerRecord.fields,ownerRecord.fields)
   assert.equal(viewerRecord.allowedActions.some(action=>action.action==='record.patch'&&action.enabled),false)
   assert.equal(ownerRecord.createdAt,new Date(row.createdAt).toISOString())
   assert.equal(ownerRecord.updatedAt,new Date(row.modifiedAt).toISOString())
   const value=label=>{
    const column=table.fields.find(field=>field.label===label)
    assert.ok(column,label)
    const actual=ownerRecord.fields[column.id]
    assert.equal(actual.state,'value',label)
    if(column.type==='select')return column.options.find(option=>option.id===actual.value)?.label??null
    if(column.type==='multi_select')return actual.value.map(id=>column.options.find(option=>option.id===id).label)
    return actual.value
   }
   for(const [index,column] of sheet.columns.entries()){
    const cell=row.cells[index]
    const expected=column.title==='Coordinator'?`${cell.displayValue} <${cell.value}>`:
     column.type==='MULTI_PICKLIST'?cell.objectValue.values:
     column.title==='Estimated cost'?String(cell.value):cell.value??null
    assert.deepEqual(value(column.title),expected,column.title)
   }
   assert.equal(value('Smartsheet row number'),String(row.rowNumber))
   assert.equal(value('Smartsheet created by'),`${row.createdBy.name} <${row.createdBy.email}>`)
   assert.equal(value('Smartsheet modified by'),`${row.modifiedBy.name} <${row.modifiedBy.email}>`)
   const sameTableParent=map.find(item=>item.sourceTableId===String(sheet.id)&&item.sourceRecordId===String(row.parentId))
   if(sameTableParent){
    assert.equal(value('Smartsheet parent').recordId,sameTableParent.recordId)
    assert.deepEqual(value('Previous task · dependency records').map(ref=>ref.recordId),[sameTableParent.recordId])
   }
   if(sheetIndex===0&&rowIndex<2){
    const target=row.cells[9].linkInFromCell
    const linked=map.find(item=>item.sourceTableId===String(target.sheetId)&&item.sourceRecordId===String(target.rowId))
    const relation=value('Site reference · Smartsheet link to Service sites')
    assert.equal(relation.entityId,linked.entityId)
    assert.equal(relation.recordId,linked.recordId)
   }
   if(browser)for(const cookie of [runtime.cookie,viewerSession.cookie]){
    const context=await browser.newContext()
    try{
     await context.addCookies(browserCookies(cookie,runtime.origin))
     const page=await context.newPage()
     await page.goto(`${runtime.origin}/app/records/${entry.appId}/${entry.entityId}/${entry.recordId}`)
     await page.getByRole('heading',{name:row.cells[0].value,exact:true}).waitFor()
     await page.getByText('Estimated cost',{exact:true}).first().waitFor()
    }finally{await context.close()}
   }
  }
  const first=map[0],privatePath=`/app/records/${first.appId}/${first.entityId}/${first.recordId}`
  const signedOut=await fetch(runtime.origin+privatePath,{redirect:'manual'})
  assert.ok(signedOut.status>=300&&signedOut.status<400)
  assert.equal(new URL(signedOut.headers.get('location'),runtime.origin).pathname,'/signin')
  return {jobId:job.id,timings,tables:receipt.tables.map(table=>({id:table.tableKey,read:table.rowsRead,created:table.created,rejected:table.rejected})),
   people:decisions(people.people),shares:decisions(people.shares),omissions:Object.fromEntries(Object.entries(losses).map(([kind,items])=>[kind,items.length])),
   samples:samples.map(([sheet,row])=>String(source.sheets[sheet].rows[row].id))}
 }finally{await runtime.close()}
}
