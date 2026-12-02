import {basename} from 'node:path'
import {readFile} from 'node:fs/promises'

const prefix='/api/v1/records/base-import'

/** request(path, init) uses the owner's existing Cradle session. The mover keeps
 * the uploaded file, IDs and acknowledgments together without logging cells. */
export async function planSmartsheetMove(request, filename, name) {
  if(!basename(filename).toLowerCase().endsWith('.smartsheet.json'))throw new Error('The Smartsheet people move requires a .smartsheet.json capture with sheets, users and shares.')
  const file=new File([await readFile(filename)],basename(filename),{type:'application/json'})
  const upload=(extra={})=>{
    const form=new FormData()
    form.set('files',file)
    form.set('options',JSON.stringify({name}))
    for(const [key,value] of Object.entries(extra))form.set(key,value)
    return form
  }
  const preview=await call(request,'/preview',{method:'POST',body:upload()})
  if(!preview.source?.smartsheet)throw new Error('Cradle did not recognize the Smartsheet roster and shares.')
  return {preview,upload}
}

export async function applySmartsheetMove(request, plan, {acceptLoss,acceptActivePeople,signal,onStage=()=>{}}) {
  if(acceptLoss!==true||acceptActivePeople!==true)throw new Error('Review the source losses and eligible active people before applying.')
  const {preview,upload}=plan
  const reviewed=await call(request,'/review',{method:'POST',signal,body:upload({
    identities:JSON.stringify(preview.identities),fingerprint:preview.fingerprint,acceptLoss:String(acceptLoss),
  })})
  onStage('reviewed')
  let job=await call(request,'/adopt',post({reviewId:reviewed.reviewId,fingerprint:reviewed.fingerprint,physicalFingerprint:reviewed.physicalFingerprint,acceptLoss},signal))
  onStage('adopted')
  const path='/jobs/'+job.id
  while(job.state!=='completed'){
    if(!['queued','applying'].includes(job.state))throw new Error(`Smartsheet import ${job.id} is ${job.state}. Inspect its report before continuing.`)
    job=await call(request,path+'/resume',post({},signal))
  }
  onStage('records reconciled by native import')
  const people=await call(request,path+'/smartsheet-people',post({acceptActivePeople},signal))
  const receipt=await call(request,path+'/receipt.json',{signal})
  onStage('people and receipt')
  return {job,people,receipt}
}

const post=(body,signal)=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal})
async function call(request,path,init){
  const response=await request(prefix+path,init)
  const content=await response.json()
  if(!response.ok)throw new Error(`Cradle ${path} returned HTTP ${response.status}: ${content.error?.message??'request failed'}`)
  return content.data
}
