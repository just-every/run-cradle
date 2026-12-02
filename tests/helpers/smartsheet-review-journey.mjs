import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {planSmartsheetMove} from '../../scripts/move-smartsheet.mjs'
import {workbook} from './workbook-fixtures.mjs'
import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {recordsImportBrowserRuntime} from './records-import-browser-runtime.mjs'
import {confirmHttpSession} from './base-http-session.mjs'

const prefix='/api/v1/records/base-import'
const guest={id:6,email:'client@example.test',name:'Client',status:'ACTIVE',seatType:'GUEST',isInternal:false}
function capture(name){
  return new File([JSON.stringify({
    sheets:[{id:1,name,totalRowCount:1,columns:[{id:2,title:'Name',type:'TEXT_NUMBER',primary:true}],
      rows:[{id:4,rowNumber:1,createdAt:'2026-01-01T00:00:00Z',modifiedAt:'2026-01-01T00:00:00Z',cells:[{columnId:2,value:'Example'}]}]}],
    users:{pageNumber:1,totalPages:1,totalCount:1,data:[guest]},
    shares:{1:{item:{items:[{id:'guest-share',userId:6,email:guest.email,type:'USER',accessLevel:'VIEWER',scope:'ITEM'}]},workspace:{items:[]}}},
  })],'accounts.smartsheet.json')
}
async function data(response){
  assert.equal(response.status,200)
  return (await response.json()).data
}
function upload(file,name,preview){
  const form=new FormData()
  form.set('files',file)
  form.set('options',JSON.stringify({name}))
  if(preview){
    form.set('identities',JSON.stringify(preview.identities))
    form.set('fingerprint',preview.fingerprint)
    form.set('acceptLoss','true')
  }
  return {method:'POST',body:form}
}

export async function smartsheetReviewJourney(sessionRequest){
  const runtime=await recordsImportBrowserRuntime(0,{testClock:true})
  try {
    const {db}=runtime,req=await sessionRequest(runtime.origin,runtime.cookie)
    const directory=await mkdtemp(join(tmpdir(),'smartsheet-workbook-'))
    try{
      const path=join(directory,'accounts.xlsx')
      await writeFile(path,workbook())
      await assert.rejects(planSmartsheetMove(req,path,'Wrong source'),/Smartsheet/i)
      assert.equal(await db.prepare('SELECT count(*) n FROM manual_record_bases').first('n'),0)
    }finally{await rm(directory,{recursive:true,force:true})}
    let now=Date.now()
    const request=(path,init)=>req(prefix+path,{...init,headers:{...init?.headers,'x-cradle-test-now':String(now)}})
    const post=(path,body)=>request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    async function review(file,name){
      const preview=await data(await request('/preview',upload(file,name)))
      return data(await request('/review',upload(file,name,preview)))
    }
    function adopt({reviewId,fingerprint,physicalFingerprint}){
      return post('/adopt',{reviewId,fingerprint,physicalFingerprint,acceptLoss:true})
    }
    async function complete(reviewed){
      let job=await data(await adopt(reviewed))
      while(['applying','queued'].includes(job.state))job=await data(await post('/jobs/'+job.id+'/resume',{}))
      assert.equal(job.state,'completed')
      return job
    }
    const carry=job=>post('/jobs/'+job.id+'/smartsheet-people',{acceptActivePeople:true})
    const countGuests=()=>db.prepare('SELECT count(*) n FROM oa_operators WHERE email=?').bind(guest.email).first('n')
    const file=capture('Accounts')
    const reviews=await Promise.all([review(file,'Clients'),review(file,'Clients')])
    assert.equal(reviews[0].reviewId,reviews[1].reviewId)
    assert.equal(await db.prepare('SELECT count(*) n FROM manual_record_previews').first('n'),1)
    const corrected=await review(file,'Customers')
    assert.equal((await adopt(reviews[0])).status,409,'Superseded mapping cannot be adopted')
    now+=31*60*1000
    const renewed=await review(file,'Customers')
    assert.ok(renewed.schemaImpact.expiresAt>corrected.schemaImpact.expiresAt)
    const job=await complete(renewed)
    assert.equal((await complete(await review(file,'Customers'))).id,job.id)
    assert.equal(await db.prepare('SELECT count(*) n FROM ik_jobs').first('n'),1)

    // Effective access on an expired-trial sheet is read-only for commenters too.
    const readonly=JSON.parse(await capture('Expired trial').text())
    readonly.sheets[0].readOnly=true
    readonly.users.data[0]={id:7,name:'Internal reviewer',email:'reviewer@example.test',status:'ACTIVE'}
    Object.assign(readonly.shares[1].item.items[0],{id:'comment-share',userId:7,email:'reviewer@example.test',accessLevel:'COMMENTER'})
    readonly.users.totalCount++
    readonly.users.data.push({id:8,name:'Temporary reviewer',email:'temporary@example.test',status:'ACTIVE',
      seatType:'PROVISIONAL_MEMBER',provisionalExpirationDate:'2027-01-01T00:00:00Z'})
    readonly.shares[1].item.items.push({id:'temporary-share',userId:8,type:'USER',scope:'ITEM',accessLevel:'VIEWER'})
    const readonlyFile=new File([JSON.stringify(readonly)],'expired.smartsheet.json')
    const readonlyJob=await complete(await review(readonlyFile,'Expired trial'))
    const limited=await data(await carry(readonlyJob))
    const temporary=limited.people.find(user=>user.id==='8')
    assert.equal(temporary.state,'not-carried')
    assert.ok(temporary.reason)
    assert.equal(await db.prepare('SELECT COUNT(*) n FROM oa_operators WHERE email=?').bind('temporary@example.test').first('n'),0)
    assert.equal(limited.shares[0].state,'not-carried')
    assert.ok(limited.shares[0].reason)
    assert.equal(await db.prepare('SELECT count(*) n FROM manual_base_roles WHERE app_id=?').bind(readonlyJob.destination).first('n'),0)

    const separate=await review(capture('Private orders'),'Private orders'),privateJob=await complete(separate)
    const table=separate.schemaImpact.schemas[0],appId=privateJob.destination
    const create=await req('/api/v1/commands/record.create',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      commandId:createUlid(),expected:[{ref:{appId,entityId:'00000000000000000000000001',recordId:table.id},version:table.version}],
      input:{appId,entityId:table.id,values:{[table.primaryFieldId]:'Private follow-up'}},
    })})
    assert.equal(create.status,200)
    assert.equal((await carry(privateJob)).status,409,'Unreviewed destination records block sharing')
    assert.equal(await countGuests(),0)

    const receipt=()=>request('/jobs/'+job.id+'/receipt.json').then(data)
    assert.equal((await receipt()).smartsheet.peopleState,'pending')
    const owner=await db.prepare('SELECT id FROM authority_principals WHERE initial_owner=1').first('id')
    await db.prepare('UPDATE authority_principals SET initial_owner=0 WHERE id=?').bind(owner).run()
    assert.ok([401,403,404].includes((await carry(job)).status),'Current installation ownership is required')
    assert.equal(await countGuests(),0)
    assert.equal(await db.prepare('SELECT count(*) n FROM smartsheet_people_receipts WHERE job_id=?').bind(job.id).first('n'),0)
    await db.prepare('UPDATE authority_principals SET initial_owner=1 WHERE id=?').bind(owner).run()

    const people=await data(await carry(job))
    assert.deepEqual(people.people,[{id:String(guest.id),state:'carried'}])
    assert.deepEqual(people.shares,[{id:'guest-share',sheetId:'1',state:'carried'}])
    assert.deepEqual(await data(await carry(job)),people)
    assert.equal((await receipt()).smartsheet.peopleState,'applied')
    const scope=await db.prepare('SELECT g.app_id FROM operators o JOIN authority_guests g ON g.principal_id=o.id WHERE o.email=?').bind(guest.email).first('app_id')
    assert.equal(scope,job.destination)
    const session=await confirmHttpSession(runtime.origin,guest.email)
    const customer=await sessionRequest(runtime.origin,session.cookie)
    const result=await data(await customer('/api/v1/apps/'+job.destination+'/entities/'+renewed.schemaImpact.schemas[0].id+'/query',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({limit:1})}))
    assert.equal(result.total.value,1)
    assert.equal((await customer('/api/v1/apps/'+privateJob.destination)).status,404)
  } finally {await runtime.close()}
}
