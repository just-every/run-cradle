import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { request } from '@playwright/test'

class ImportDriverError extends Error {}
const prefix = '/api/v1/records/base-import'
export async function moveAirtable(send, file, { apply = false, people = false, reviewedFingerprint, log = () => {} } = {}) {
 const started = performance.now()
 const stage = (phase, data = {}) => log({phase,seconds:Number(((performance.now()-started)/1000).toFixed(2)),...data})
 async function call(route, {method = 'GET', options, form, data} = {}) {
  // The HTTP client can put request headers in transport errors.
  let response, reply
  try {
   response = await send(route, {method, ...(options?{headers:options}:{}), ...(form?{form}:{}), ...(data?{data}:{})})
  } catch {
   throw new ImportDriverError(`${method} ${route}: request failed before a response was received.`)
  }
  try { reply = await response.json() }
  catch { throw new ImportDriverError(`${method} ${route}: invalid JSON response.`) }
  const status = typeof response.status==='function'?response.status():response.status
  if(status!==200)throw new ImportDriverError(`${method} ${route}: HTTP ${status} ${reply.error?.code??'unexpected_response'}`)
  return reply
 }
 const csrf = (await call('/auth/csrf')).csrfToken
 const headers = {'x-csrf-token':csrf}
 const options = JSON.stringify({name:'',airtablePeople:people})
 const upload = (action, preview) => call(prefix+'/'+action, {
  method:'POST',options:headers,
  form:{files:file,options,...(preview?{fingerprint:preview.fingerprint,acceptLoss:'true'}:{})},
 })
 const preview = (await upload('preview')).data
 const counts = preview.report.tables.map(table=>({table:table.label,in:table.rowsRead,planned:table.created,rejected:table.rejected}))
 const baseId = preview.source.airtable.baseId
 stage('preview',{baseId,fingerprint:preview.fingerprint,counts,people:preview.source.airtable.people.length,
  access:people?preview.source.airtable.people.map(({sourceId,role})=>({sourceId,role})):[],
  losses:preview.source.airtable.losses,
  diagnostics:preview.report.diagnostics.filter(item=>['CELL_CONVERSION','UNSUPPORTED_SOURCE_FIELD','RECIPROCAL_DISAGREEMENT','LINK_CONVERTED'].includes(item.code))
   .filter(item=>item.code!=='LINK_CONVERTED'||item.message.includes('not found'))
   .map(({code,tableKey,columnKey,rowKey})=>({code,tableKey,columnKey,rowKey}))})
 if(!apply)return {preview}
 if(reviewedFingerprint!==preview.fingerprint)throw new ImportDriverError('The file or options differ from the reviewed preview. Run a dry preview and supply its fingerprint to apply.')
 const review = (await upload('review',preview)).data
 stage('reviewed',{baseId,reviewId:review.reviewId})
 const post = (route,data) => call(route,{method:'POST',options:headers,data})
 const adoption = {reviewId:review.reviewId,fingerprint:review.fingerprint,physicalFingerprint:review.physicalFingerprint,acceptLoss:true}
 let job = (await post(prefix+'/adopt',adoption)).data
 const jobRoute = prefix+'/jobs/'+job.id
 stage('adopted',{jobId:job.id,state:job.state})
 if(job.state==='completed'){
  const status = (await call(jobRoute)).data
  if(status.airtablePeoplePending)job = (await post(jobRoute+'/resume',{})).data
 }
 while(job.state==='queued'||job.state==='applying'){
  const next = (await post(jobRoute+'/resume',{})).data
  if(next.state===job.state && next.checkpoint<=job.checkpoint)throw new ImportDriverError(`Job ${job.id} returned no durable progress.`)
  job = next
 }
 if(job.state!=='completed')throw new ImportDriverError(`Job ${job.id} reached ${job.state}. Read its retained report.`)
 const receipt = (await call(jobRoute+'/receipt.json')).data
 if(!receipt.reconciliation.ok || receipt.airtable.people.some(person=>person.state==='pending'))
  throw new ImportDriverError(`Job ${job.id} has unreconciled effects or pending people. Read its receipt.`)
 stage('reconciled',{
  jobId:job.id,appId:receipt.job.appId,
  reconciliation:receipt.reconciliation,
  counts:receipt.tables.map(table=>({table:table.label,in:table.rowsRead,carried:table.created,notCarried:table.rejected})),
  people:receipt.airtable.people.reduce((count,person)=>({...count,[person.state]:(count[person.state]??0)+1}),{}),
  peopleNotCarried:receipt.airtable.people.filter(person=>person.state==='not-carried'),
  linkDifferences:receipt.airtable.linkDifferences,
 })
 return {preview,receipt}
}

async function main() {
 const { values } = parseArgs({options:{
  origin:{type:'string'},file:{type:'string'},session:{type:'string'},
  apply:{type:'boolean'},people:{type:'boolean'},fingerprint:{type:'string'},
 }})
 if(!values.origin||!values.file||!values.session)
  throw new ImportDriverError('Use --origin URL --file FILE.airtable.json --session OWNER_STORAGE_STATE [--apply] [--people].')
 if(values.apply&&!/^[a-f0-9]{64}$/.test(values.fingerprint??''))
  throw new ImportDriverError('--apply requires --fingerprint from the reviewed dry preview.')
 const baseURL = new URL(values.origin).origin
 if(/\.airtable\.json$/i.test(values.file)===false)throw new ImportDriverError('The file must end in .airtable.json.')
 let context
 try {
  context = await request.newContext({baseURL,storageState:values.session,extraHTTPHeaders:{origin:baseURL},timeout:60_000})
 } catch {
  throw new ImportDriverError('Could not open the owner session. Check the private Playwright storage state file.')
 }
 const deadline = setTimeout(()=>void context.dispose(),300_000)
 try{
  const file = {name:basename(values.file),mimeType:'application/json',buffer:await readFile(values.file)}
  await moveAirtable((route,{form,...rest})=>context.fetch(route,{...rest,...(form?{multipart:form}:{}),maxRedirects:0}),file,{
   apply:values.apply,people:values.people,reviewedFingerprint:values.fingerprint,log:event=>console.log(JSON.stringify(event)),
  })
 }finally{clearTimeout(deadline);await context.dispose()}
}
if(process.argv[1]===import.meta.filename)await main().catch(error=>{console.error(error instanceof ImportDriverError?error.message:'Import failed. Check the origin, local files, and owner session.');process.exitCode=1})
