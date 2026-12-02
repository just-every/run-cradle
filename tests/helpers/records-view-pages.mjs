import assert from 'node:assert/strict'

// An all-page read can take longer than one request. Bound each cursor step
// with the normal browser timeout and check the whole returned chain.
export async function waitForSavedViewPages(page, activate, matchesQuery) {
 const requests=[]
 const matches=request=>{
  const path=new URL(request.url()).pathname
  if(request.method()!=='POST'||!/^\/api\/v1\/views\/[^/]+\/query$/.test(path))return false
  const body=request.postDataJSON()
  return body!==null&&matchesQuery(path,body)
 }
 const collect=request=>{if(matches(request))requests.push(request)}
 page.on('requestfinished',collect)
 try{
  await activate()
  let cursor,total=0
  do{
   if(!requests.length)await page.waitForEvent('requestfinished',{predicate:matches})
   const request=requests.shift(),response=await request.response()
   if(response.status()!==200)assert.fail(await response.text())
   assert.equal(request.postDataJSON().cursor,cursor,'View pages follow the returned cursor')
   const {data}=await response.json()
   total+=data.records.items.length
   cursor=data.records.nextCursor??undefined
  }while(cursor)
  return total
 }finally{page.off('requestfinished',collect)}
}

export async function waitForSavedViewSummary(page, activate) {
 await waitForSavedViewPages(page,activate,(_path,body)=>Array.isArray(body.fields)&&body.includeGroups===false)
 await page.getByRole('region',{name:'Saved view summaries',exact:true}).locator('dd').first().waitFor()
}
