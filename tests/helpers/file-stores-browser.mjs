import {importStoreSnapshot,portableStoreFixture} from './store-reference-exits.mjs'
import {fileStoreActors} from './file-stores-actors.mjs'
import {browserCookies} from './session-cookies.mjs'
import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {workbookDoors} from './workbook-http.mjs'
import {recordsJourney} from './records-browser-journey.mjs'
import {missingStoreReturn} from './store-reference-missing.mjs'
import {writeFile} from 'node:fs/promises'
import path from 'node:path'
/** The attachment cell and its chooser at one width: connect, choose, attach, save, and read the reference back. */
export async function fileStoresBrowser(page,h,width,output){
 const beforeFiles=(await h.db.prepare('SELECT count(*) n FROM evidence_files').first()).n
 const j=recordsJourney(page,h.origin,output,width),d=await workbookDoors(h),appId=createUlid(),entityId=createUlid(),nameId=createUlid(),filesId=createUlid()
 const preview=await d.call('/api/v1/records/schema-preview',{appId,name:`Store files ${width}`,tables:[{id:entityId,label:'Files',primaryFieldId:nameId,fields:[{id:nameId,label:'Name',type:'text',required:true,unique:false},{id:filesId,label:'Attachments',type:'attachment',required:false,unique:false}]}]})
 await d.command('release.adopt',{kind:'manual_schema',previewId:preview.id})
 const entity=(await d.call(`/api/v1/apps/${appId}/entities`)).items.find(e=>e.id===entityId)
 const created=await d.command('record.create',{appId,entityId,values:{[nameId]:'synthetic-cradle-site'}},[{ref:{appId,entityId:'00000000000000000000000001',recordId:entityId},version:entity.version}])
 const {people,command}=await fileStoreActors(h,appId)
 await page.context().addCookies(browserCookies(people.editor.cookie,h.origin))
 const edge='https://accounts.google.com/**'
 await page.route(edge,async route=>{const consent=new URL(route.request().url());await route.fulfill({status:302,headers:{location:h.origin+'/oauth/google/callback?'+new URLSearchParams({code:'synthetic-cradle-code-2',state:consent.searchParams.get('state')})}})})
 try{
 await page.goto(`${h.origin}/app/records/${appId}`);await j.table('Files')
 await j.action(page.getByRole('link',{name:'synthetic-cradle-site',exact:true}).first());await j.action(page.getByRole('button',{name:'Edit record',exact:true}))
 await j.capture('file-store-cell-empty')
 await j.action(page.getByRole('button',{name:'Choose from a file store',exact:true}))
 const returnTo=page.url(),network=await page.context().newCDPSession(page),redirects=[]
 try{
  await network.send('Network.enable')
  // Playwright reports the service worker's final HTML under the callback URL.
  // Chromium's redirect event still carries the actual OAuth response status.
  network.on('Network.requestWillBeSent',({request,redirectResponse})=>{
   if(!redirectResponse)return
   const url=new URL(redirectResponse.url)
   if(url.origin===h.origin&&url.pathname==='/oauth/google/callback')redirects.push({status:redirectResponse.status,returnedToRecord:request.url===returnTo})
  })
  const returned=page.waitForEvent('framenavigated',{predicate:frame=>frame===page.mainFrame()&&frame.url()===returnTo})
  await Promise.all([returned,j.action(page.getByRole('button',{name:'Connect Google Drive',exact:true}))])
  assert.deepEqual(redirects,[{status:303,returnedToRecord:true}])
 }finally{await network.detach()}
 await page.goto(`${h.origin}/app/records/${appId}`);await j.table('Files')
 await j.action(page.getByRole('link',{name:'synthetic-cradle-site',exact:true}).first());await j.action(page.getByRole('button',{name:'Edit record',exact:true}))
 await j.action(page.getByRole('button',{name:'Choose from a file store',exact:true}))
 assert.equal(await page.getByRole('checkbox',{name:'Share previews of files I attach with people who can read this field',exact:true}).isChecked(),false,'Preview sharing starts off and is offered at attach time')
 await j.action(page.getByRole('button',{name:'Show files',exact:true}))
 await page.getByRole('button',{name:'Attach synthetic-cradle-plan.png',exact:true}).waitFor({timeout:8000}).catch(async e=>{throw new Error('Chooser state: '+await page.locator('.cr-store-chooser').innerText()+' | '+e.message)})
 await j.capture('file-store-chooser')
 await j.action(page.getByRole('button',{name:'Attach synthetic-cradle-plan.png',exact:true}))
 await j.command(page.getByRole('button',{name:'Save record',exact:true}),'record.patch')
 await page.getByRole('link',{name:/synthetic-cradle-plan\.png/}).waitFor()
 const thumb=page.locator('.cr-store-thumb');await thumb.waitFor();assert.equal(await thumb.evaluate(image=>image.complete&&image.naturalWidth>0),true,'The thumbnail loaded from the store on demand')
 assert.match(await page.locator('.cr-store-reference').innerText(),/Image · Google Drive/)
 await j.capture('file-store-cell-attached')
 assert.equal((await h.db.prepare('SELECT count(*) n FROM evidence_files').first()).n,beforeFiles,'Opening and attaching never copies bytes into private custody')
 assert.equal(await page.getByRole('button',{name:'Keep a copy',exact:true}).count(),0,'An editor cannot request custody copies')
 }finally{await page.unroute(edge);await page.context().addCookies(browserCookies(h.cookie,h.origin))}
 // The installation owner's provider controls are on this same attachment surface.
 await page.goto(`${h.origin}/app/records/${appId}`);await j.table('Files')
 await j.action(page.getByRole('link',{name:'synthetic-cradle-site',exact:true}).first());await j.action(page.getByRole('button',{name:'Edit record',exact:true}))
 await j.action(page.getByRole('button',{name:'Choose from a file store',exact:true}))
 await j.action(page.getByText('File store policy',{exact:true}))
 await page.getByRole('combobox',{name:/^Who may connect Google Drive/}).waitFor()
 await j.capture('file-store-owner-policy')
 // Saving a provider policy inside the open record editor stores it; writers is restored for the next width.
 for(const role of ['installation-owner','writers']){
  await page.getByRole('combobox',{name:/^Who may connect Google Drive/}).selectOption(role)
  const saved=page.waitForResponse(r=>r.url().endsWith('/file-stores/settings')&&r.request().method()==='POST')
  await j.action(page.getByRole('button',{name:'Save Google Drive policy',exact:true}));assert.equal((await saved).status(),200)
  assert.equal((await h.db.prepare("SELECT connect_role FROM file_store_policies WHERE provider='google-drive'").first()).connect_role,role)
 }
 await page.goto(`${h.origin}/app/records/${appId}`);await j.table('Files');await j.action(page.getByRole('link',{name:'synthetic-cradle-site',exact:true}).first())
 const ref=created.value.ref,before=(await d.call(`/api/v1/apps/${appId}/entities/${entityId}/records/${ref.recordId}`)).record,reference=before.fields[filesId].value[0].reference
 await page.getByRole('button',{name:'Keep a copy',exact:true}).waitFor();await j.capture('file-store-keep-copy-request')
 const saved=page.waitForResponse(r=>r.url().endsWith('/file-stores/keep-copy')&&r.request().method()==='POST')
 await j.action(page.getByRole('button',{name:'Keep a copy',exact:true}));const response=await saved;if(response.status()!==200)assert.fail(await response.text())
 const attachment=page.getByRole('link',{name:'Open attachment',exact:true});await attachment.waitFor();const copyRecord=(await d.call(`/api/v1/apps/${appId}/entities/${entityId}/records/${ref.recordId}`)).record,copy={record:copyRecord,fileId:copyRecord.fields[filesId].value.find(m=>m.fileId).fileId};assert.ok((await attachment.getAttribute('href')).includes(copy.fileId));await j.capture('file-store-keep-copy-retained')
 const bytes=await page.request.get(h.origin+`/api/v1/files/${copy.fileId}/content`);assert.equal(bytes.status(),200);assert.deepEqual(await bytes.body(),h.fileStoresProvider.payload('google-drive',0))
 // The archive journey proves these exact revoked connection fields; the record must show reconnect beside the retained copy.
 await command(people.editor.cookie,'record.patch',{ref,changes:{[filesId]:[{fileId:copy.fileId},{reference}]}},[{ref,version:copy.record.version}])
 await h.db.prepare("UPDATE provider_connections SET state='unconfigured',credential_ref=NULL,consent_scopes_json='[]',share_previews=0,account_verified=0 WHERE id=?").bind(reference.connectionId).run()
 await h.db.prepare('DELETE FROM connection_credentials WHERE connection_id=?').bind(reference.connectionId).run()
 await page.reload();await page.getByRole('link',{name:'Open attachment',exact:true}).waitFor();await page.locator('.cr-store-reference').getByRole('button',{name:'Connect Google Drive to preview',exact:true}).waitFor();await j.capture('file-store-copy-and-reconnect')
}


export async function unresolvedStoresBrowser(page,h,width,output){
 const j=recordsJourney(page,h.origin,output,width),fixture=portableStoreFixture(),{preview,job}=await importStoreSnapshot(h,fixture.snapshot)
 let thumbnails=0;const observe=request=>{if(request.url().includes('/file-stores/thumbnail'))thumbnails++};page.on('request',observe)
 try{await page.goto(`${h.origin}/app/records/${preview.identities.appId}`);await j.table('Files');await j.action(page.getByRole('link',{name:'synthetic-cradle-returned-files',exact:true}).first());await page.locator('.cr-store-reference').first().waitFor();assert.equal(await page.locator('.cr-store-reference .cr-badge').count(),5);assert.equal(await page.locator('.cr-store-thumb').count(),0);for(const reference of fixture.refs){const cell=page.locator('.cr-store-reference').filter({hasText:reference.name});assert.ok((await cell.innerText()).includes('2,048'));assert.equal(await cell.getByRole('link').getAttribute('href'),reference.link)}await j.capture('file-store-return-unresolved');assert.equal(thumbnails,0);await page.goto(`${h.origin}/app/records/?import=base&job=${job.id}&receipt=1`);await page.getByRole('heading',{name:'Unresolved store references',exact:true}).waitFor();await j.capture('file-store-return-receipt')}finally{page.off('request',observe)}
}

export async function resolvedStoresBrowser(page,h,width,output){
 await missingStoresBrowser(page,h,width,output)
 const j=recordsJourney(page,h.origin,output,width),d=await workbookDoors(h),fixture=portableStoreFixture(),seed=await importStoreSnapshot(h,fixture.snapshot)
 async function connect(appId,provider){const id=(await d.command('connection.configure',{appId,adapterId:provider,name:'synthetic-cradle-browser-return-'+provider,accountId:'ignored-caller-account',scopes:[],ownership:[],credentialRef:null})).value.connectionId,consent=(await d.command('connection.begin-consent',{connectionId:id,returnTo:'/app/records'})).value,family=provider==='onedrive'?'microsoft':'google',response=await d.raw('/oauth/'+family+'/callback?'+new URLSearchParams({code:'synthetic-cradle-code-2',state:new URL(consent.authorizationUrl).searchParams.get('state')}));assert.equal(response.status,303);await response.arrayBuffer();return id}
 const seedId=seed.preview.identities.appId,seedEntity=seed.preview.identities.tables[fixture.entityId].entityId,seedField=seed.preview.identities.tables[fixture.entityId].fields[fixture.filesId],driveId=await connect(seedId,'google-drive'),graphId=await connect(seedId,'onedrive'),address={appId:seedId,entityId:seedEntity,fieldId:seedField},drive=await d.call('/api/v1/records/file-stores/browse',{...address,connectionId:driveId}),graph=await d.call('/api/v1/records/file-stores/browse',{...address,connectionId:graphId})
 const changedItem=drive.items[width===390?1:0],unverifiedItem=drive.items[2],graphItem=graph.items[2],portable=(item,provider,account,digest=item.digest)=>({kind:'store',schema:1,provider,account,itemId:item.itemId,name:item.name,type:item.mediaType,size:item.size,modified:item.modifiedAt,digest,link:item.link,attachedBy:fixture.refs[0].attachedBy,attachedAt:'2026-10-20T01:02:03.000Z'})
 fixture.snapshot.base.tables[0].records[0].values[fixture.filesId]=[portable(graphItem,'onedrive',graph.account),portable(changedItem,'google-drive',drive.account),portable(unverifiedItem,'google-drive',drive.account,null)]
 const returned=await importStoreSnapshot(h,fixture.snapshot),appId=returned.preview.identities.appId;await connect(appId,'onedrive');await connect(appId,'google-drive')
 await page.goto(`${h.origin}/app/records/${appId}`);await j.table('Files');await j.action(page.getByRole('link',{name:'synthetic-cradle-returned-files',exact:true}).first())
 async function check(item,provider,expected){const cell=page.locator('.cr-store-reference').filter({hasText:item.name}).filter({hasText:provider}),response=page.waitForResponse(r=>r.url().endsWith('/file-stores/resolve')&&r.request().method()==='POST'),ready=expected==='changed'?null:page.waitForNavigation({waitUntil:'domcontentloaded'});await j.action(cell.getByRole('button',{name:'Check my store',exact:true}));const answer=await response;if(answer.status()!==200)assert.fail(await answer.text());assert.equal(answer.status(),200);if(ready)await ready;return cell}
 let graphCell=await check(graphItem,'OneDrive','resolved');await graphCell.getByText('Unresolved',{exact:true}).waitFor({state:'detached'});await j.capture('file-store-return-resolved')
 const unverified=await check(unverifiedItem,'Google Drive','unverified');await unverified.getByText('Unverified',{exact:true}).waitFor();await j.capture('file-store-return-unverified')
 h.fileStoresProvider.changeDigest('google-drive',changedItem.itemId)
 const changed=await check(changedItem,'Google Drive','changed');await changed.getByRole('button',{name:'Confirm changed file '+changedItem.name,exact:true}).waitFor();assert.equal(await changed.locator('.cr-store-thumb').count(),0);await j.capture('file-store-return-changed-review')
 const confirmed=page.waitForResponse(r=>r.url().endsWith('/file-stores/resolve')&&r.request().method()==='POST'),ready=page.waitForNavigation({waitUntil:'domcontentloaded'});await j.action(changed.getByRole('button',{name:'Confirm changed file '+changedItem.name,exact:true}));const result=await confirmed;if(result.status()!==200)assert.fail(await result.text());assert.equal(result.status(),200);await ready;await changed.getByText('Unresolved',{exact:true}).waitFor({state:'detached'});await j.capture('file-store-return-changed-confirmed')
 // The same record door offers reviewed multi-selection without resolving unselected captures.
 const currentDrive=await d.call('/api/v1/records/file-stores/browse',{...address,connectionId:driveId}),bulkItems=currentDrive.items,bulkSnapshot=structuredClone(fixture.snapshot)
 bulkSnapshot.base.tables[0].records[0].values[fixture.filesId]=bulkItems.map(item=>portable(item,'google-drive',currentDrive.account))
 const bulkReturn=await importStoreSnapshot(h,bulkSnapshot),bulkApp=bulkReturn.preview.identities.appId;await connect(bulkApp,'google-drive')
 await page.goto(`${h.origin}/app/records/${bulkApp}`);await j.table('Files');await j.action(page.getByRole('link',{name:'synthetic-cradle-returned-files',exact:true}).first())
 const selected=bulkItems.slice(0,2)
 for(const item of selected){
  h.fileStoresProvider.changeDigest('google-drive',item.itemId)
  const cell=page.locator('.cr-store-reference').filter({hasText:item.name}),checked=page.waitForResponse(r=>r.url().endsWith('/file-stores/resolve')&&r.request().method()==='POST')
  await j.action(cell.getByRole('button',{name:'Check my store',exact:true}));assert.equal((await checked).status(),200)
  const checkbox=cell.getByRole('checkbox',{name:'Select changed file '+item.name,exact:true});await checkbox.waitFor();assert.equal(await checkbox.isChecked(),false);await j.setChecked(checkbox,true)
 }
 assert.equal(await page.locator('.cr-store-thumb').count(),0,'Review does not fetch thumbnails or bind any reference')
 const confirmation=page.getByRole('group',{name:'Confirm selected changed files',exact:true});for(const item of selected)assert.ok((await confirmation.innerText()).includes(item.name))
 await j.capture('file-store-bulk-changed-review')
 const confirmedBulk=page.waitForResponse(r=>r.url().endsWith('/file-stores/resolve-bulk')&&r.request().method()==='POST'),bulkReady=page.waitForNavigation({waitUntil:'domcontentloaded'})
 await j.action(confirmation.getByRole('button',{name:'Confirm 2 changed files',exact:true}));const bulkResponse=await confirmedBulk;if(bulkResponse.status()!==200)assert.fail(await bulkResponse.text());assert.equal(bulkResponse.status(),200);await bulkReady
 for(const item of selected)assert.equal(await page.locator('.cr-store-reference').filter({hasText:item.name}).getByText('Unresolved',{exact:true}).count(),0)
 await page.locator('.cr-store-reference').filter({hasText:bulkItems[2].name}).getByText('Unresolved',{exact:true}).waitFor()
 await j.capture('file-store-bulk-changed-confirmed')
 assert.deepEqual(h.fileStoresProvider.writes,[])
}

/** Check a returned missing capture and a present control through the ordinary record screen. */
async function missingStoresBrowser(page,h,width,output){
 const j=recordsJourney(page,h.origin,output,width),proof=await missingStoreReturn(h,h.fileStoresProvider,'synthetic-cradle-code-2'),thumbnails=[]
 const observe=request=>{if(request.url().includes('/file-stores/thumbnail'))thumbnails.push(request.url().split('?')[0])}
 page.on('request',observe)
 try{
  await page.goto(`${h.origin}/app/records/${proof.appId}`);await j.table('Files');await j.action(page.getByRole('link',{name:'synthetic-cradle-returned-files',exact:true}).first())
  const missing=page.locator('.cr-store-reference').filter({hasText:proof.missing.name})
  for(let attempt=0;attempt<2;attempt++){
   const response=page.waitForResponse(r=>r.url().endsWith('/file-stores/resolve')&&r.request().method()==='POST')
   await j.action(missing.getByRole('button',{name:'Check my store',exact:true}));const answer=await response;assert.equal(answer.status(),200);const result=(await answer.json()).data
   assert.equal(result.state,'unresolved');assert.match(result.reason,/not find|not grant access/)
   await missing.getByText(result.reason,{exact:true}).waitFor();await missing.getByText('Unresolved',{exact:true}).waitFor()
   assert.equal(await missing.locator('.cr-store-thumb').count(),0);assert.equal(await missing.getByRole('link').getAttribute('href'),proof.missing.link)
   await proof.unchanged()
  }
  await j.capture('file-store-return-missing')
  await page.reload();await missing.getByRole('button',{name:'Check my store',exact:true}).waitFor();await missing.getByText('Unresolved',{exact:true}).waitFor();assert.equal(await missing.locator('.cr-store-thumb').count(),0);await proof.unchanged()
  assert.deepEqual(thumbnails,[],'A missing unresolved capture never asks for a thumbnail')
  const metadata=proof.metadataOnly()
  const versionAfterMissing=(await proof.record()).version
  const present=page.locator('.cr-store-reference').filter({hasText:proof.present.name}),response=page.waitForResponse(r=>r.url().endsWith('/file-stores/resolve')&&r.request().method()==='POST'),ready=page.waitForNavigation({waitUntil:'domcontentloaded'})
  await j.action(present.getByRole('button',{name:'Check my store',exact:true}));const answer=await response;assert.equal(answer.status(),200);await ready
  await present.getByText('Unresolved',{exact:true}).waitFor({state:'detached'});await missing.getByText('Unresolved',{exact:true}).waitFor();assert.equal(await missing.locator('.cr-store-thumb').count(),0)
  const current=await proof.record(),reference=current.fields[proof.address.fieldId].value.find(member=>member.reference.itemId===proof.missing.itemId).reference
  const resolved=current.fields[proof.address.fieldId].value.find(member=>member.reference.itemId===proof.present.itemId).reference;assert.equal(resolved.resolution,'resolved');assert.ok(resolved.connectionId)
  assert.equal(reference.connectionId,null);assert.equal(reference.resolution,'unresolved');assert.deepEqual(reference.portable,proof.captures[0]);assert.equal(JSON.stringify((await proof.portable())[0]),proof.missingPortable)
  // The resolved control may now fetch its thumbnail; resolution itself used metadata alone.
  assert.ok(metadata.length>=2)
  assert.deepEqual(h.fileStoresProvider.writes,[])
  await j.capture('file-store-return-missing-with-present-control')
  await writeFile(path.join(output,`file-store-missing-${width}.json`),JSON.stringify({width,missing:{state:reference.resolution,connectionId:reference.connectionId,versionBefore:proof.original.version,versionAfterMissing,portableUnchanged:true},present:resolved.resolution,metadata,checkpoints:j.checkpoints},null,2)+'\n')
 }finally{page.off('request',observe);proof.cleanup()}
}
