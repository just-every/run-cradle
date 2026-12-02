import {fileURLToPath} from 'node:url'
import {spawn} from 'node:child_process'
import {recordTemplateBrowser} from './helpers/record-template-browser.mjs'
import {gridRangeBrowserJourney} from './helpers/records-grid-range-browser.mjs'
import {baseAction} from './helpers/records-base-menu.mjs'
import {recordsBrowserWidths} from './helpers/records-browser-widths.mjs'
import {pickerCreateBrowser} from './helpers/records-picker-create-browser.mjs'
import {boardBrowserJourney} from './helpers/records-board-journey.mjs'
import {findBrowserJourney} from './helpers/records-find-journey.mjs'
import {listBrowserJourney} from './helpers/records-list-journey.mjs'
import {liveBrowserJourney} from './helpers/records-live-journey.mjs'
import {contract} from './contract.mjs'
import {relationFixture,relationReview} from './helpers/records-browser-relations.mjs'
import {homeBases,homeReview, builderReview, gridReview, gridEdgeReview} from './helpers/records-browser-review.mjs'
import {additionalViews} from './helpers/records-browser-additional-views.mjs'
import {retainedLaunch} from './helpers/records-browser-retained.mjs'
import {exerciseCsv} from './helpers/records-browser-csv.mjs'
import {exerciseViews} from './helpers/records-browser-views.mjs'
import {exerciseSchemaEdit} from './helpers/records-browser-edit.mjs'
import {exerciseTemplates} from './helpers/records-browser-templates.mjs'
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {chromium} from '@playwright/test'
import {recordsDashboardJourney} from './helpers/records-dashboard-journey.mjs'
import {recordsBrowserRuntime} from './helpers/records-browser-runtime.mjs'
import {recordsJourney} from './helpers/records-browser-journey.mjs'
import {accessibilityContextOptions,accessibilityWidths} from './helpers/accessibility-evidence.mjs'
const output=path.resolve(process.env.CRADLE_RECORDS_OUTPUT??'.private/records-builder/browser');await mkdir(output,{recursive:true})
contract('VIEW-017', 'Saved List outlines show only readable linked records and retain edits across reload', listBrowserJourney)
contract('FIELD-005','Vendor creation from the order picker commits together and refuses stale or denied saves',async()=>{
 let h,browser
 try{
  h=await recordsBrowserRuntime()
  browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})})
  for(const width of recordsBrowserWidths()){
   const context=await browser.newContext(accessibilityContextOptions({viewport:{width,height:900}}))
   try{
    await context.addCookies([{name:h.cookie.split('=')[0],value:h.cookie.slice(h.cookie.indexOf('=')+1),url:h.origin}])
    await pickerCreateBrowser(await context.newPage(),h)
   }finally{await context.close()}
  }
 }finally{await browser?.close();await h?.close()}
})
contract(['RECORDS-001','BASE-PUBLIC-003','VIEW-008','VIEW-015'].join('] ['),'Home presents records and bases before launch work with atomic range history at desktop and phone widths',async()=>{await writeFile(path.join(output,'home-results.json'),JSON.stringify(await homeReview(output),null,2));await gridRangeBrowserJourney()})
contract('IFACE-003','Dashboard components calculate and drill into policy-checked records',recordsDashboardJourney)
contract(['RECORDS-002','RECORDS-003'].join('] ['),'Record detail keeps one relation heading, reachable links and policy restrictions',async()=>{
 let h,browser
 try{
  h=await recordsBrowserRuntime(Number(process.env.CRADLE_RECORDS_PORT ?? 0));const fixture=await relationFixture(h);browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic'],...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})})
  const receipts=[]
  for(const width of recordsBrowserWidths([...accessibilityWidths,320])){
   const context=await browser.newContext(accessibilityContextOptions({viewport:{width,height:width<=390?844:900}})),page=await context.newPage(),j=recordsJourney(page,h.origin,output,width)
   try{await context.addCookies([{name: h.cookie.split('=')[0], value: h.cookie.slice(h.cookie.indexOf('=')+1),url:h.origin}]);receipts.push({width,...await relationReview(page,j,h,fixture),checkpoints:j.checkpoints})}finally{await context.close()}
  }
  await writeFile(path.join(output,'relation-results.json'),JSON.stringify(receipts,null,2))
 }finally{await browser?.close();await h?.close()}
})
contract(['MOBILE-001','CALC-001','CALC-006','PERM-009','IFACE-006','CALC-002','FORM-002','VIEW-014','VIEW-009','VIEW-013','VIEW-015','VIEW-016','RECORDS-002','RECORDS-003','RECORDS-004','RECORDS-009','FILE-001'].join('] ['),'[SNAP-002] Manual records browser journeys and concrete UI review corrections',async()=>{
 // These two streams own separate Workers, databases, browser contexts and
 // evidence directories. Await both cleanups even when one assertion fails.
 const results=await Promise.allSettled([manualRecordsBrowser(),supportingRecordsBrowsers()])
 for(const result of results)if(result.status==='rejected')throw result.reason
})

async function supportingRecordsBrowsers(){
 // The real installation migrations are synchronous. Isolate their event
 // loop so they cannot starve the core journey's Playwright protocol/timers.
 await new Promise((resolve,reject)=>{
  const env={...process.env};delete env.NODE_TEST_CONTEXT
  const child=spawn(process.execPath,[
   '--import',fileURLToPath(new URL('./helpers/typescript-loader.mjs',import.meta.url)),
   fileURLToPath(new URL('./helpers/records-supporting-browsers.mjs',import.meta.url)),
  ],{stdio:'inherit',env})
  child.once('error',reject)
  child.once('exit',(code,signal)=>code===0?resolve():reject(new Error(`Supporting records journeys failed: ${signal??code}`)))
 })
}

async function manualRecordsBrowser(){
let h,browser,activePage
try{
 h=await recordsBrowserRuntime(Number(process.env.CRADLE_RECORDS_PORT ?? 0));const bindings=await h.runtime.getBindings();for(const key of ['AI_PROVIDER_API_KEY','OPENAI_API_KEY','ANTHROPIC_API_KEY'])assert.ok(!bindings[key],`${key} must be absent for no-AI records acceptance`);browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic'],...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})})
 const receipts=[]
 for(const width of recordsBrowserWidths([...accessibilityWidths,320])){
  const context=await browser.newContext(accessibilityContextOptions({viewport:{width,height:width<=390?844:900}})),page=await context.newPage(),j=recordsJourney(page,h.origin,output,width);activePage=page
  await context.addCookies([{name: h.cookie.split('=')[0], value: h.cookie.slice(h.cookie.indexOf('=')+1),url:h.origin}])
  const verifyRetained=await retainedLaunch(page,j,h,width)
  await page.goto(h.origin+'/app/records');await page.getByRole('button',{name:/^Base ▾/}).waitFor()
  await baseAction(page,'New base',j.action);await page.getByLabel('Base name',{exact:true}).fill(`CRM ${width}`);await page.getByLabel('Table name',{exact:true}).fill('Companies');await page.getByLabel('Field name',{exact:true}).fill('Company')
  await j.field('Website','url');await j.field('Renewal','date')
  await j.action(page.getByRole('button',{name:'Add table',exact:true}));await page.getByLabel('Table name',{exact:true}).fill('Contacts');await page.getByLabel('Field name',{exact:true}).fill('Contact');await j.field('Email');await j.field('Company link','relation',async e=>e.getByLabel('Linked table',{exact:true}).selectOption({label:'Companies'}));await j.field('Company name','computed',async e=>{await e.getByLabel('Lookup link',{exact:true}).selectOption({label:'Company link'});await e.getByLabel('Lookup source field',{exact:true}).selectOption({label:'Company'})})
  await j.action(page.getByRole('button',{name:'Add table',exact:true}));await page.getByLabel('Table name',{exact:true}).fill('Deals');await page.getByLabel('Field name',{exact:true}).fill('Deal');await j.field('Value','number');await j.field('Close date','date');await j.field('Approved','boolean');await j.field('Stage','select',async e=>e.getByLabel('Options (one per line)').fill('New\nQualified\nWon'));await j.field('Company link','relation',async e=>e.getByLabel('Linked table',{exact:true}).selectOption({label:'Companies'}));await j.field('Company name','computed',async e=>{await e.getByLabel('Lookup link',{exact:true}).selectOption({label:'Company link'});await e.getByLabel('Lookup source field',{exact:true}).selectOption({label:'Company'})})
  await builderReview(page,j);await j.capture('schema-builder');const result=await j.adopt()
  const company=await j.record({Company:'Acme 北, "Co"',Website:'https://example.test',Renewal:'2027-02-10'});await j.capture('companies')
  await j.table('Contacts');await j.record({Contact:'Alex',Email:'alex@example.test','Company link':{link:'Acme 北, "Co"'}});await j.capture('contacts')
  await j.table('Deals');await j.record({Deal:'First deal',Value:'0','Close date':'2027-01-15',Approved:false,Stage:{select:'New'},'Company link':{link:'Acme 北, "Co"'}});await j.record({Deal:'Second deal',Value:'125.25',Stage:{select:'Qualified'}});await j.record({Deal:'Third deal',Value:'200',Stage:{select:'New'}});await gridReview(page,j)
  await page.keyboard.press('Control+f');const quickFind=page.getByLabel('Find in visible fields',{exact:true});await quickFind.fill('Third');await quickFind.press('Enter');await page.getByRole('status').filter({hasText:/^1 of 1 matching cells$/}).waitFor();assert.match(await page.locator('.cr-grid-match').innerText(),/Third deal/);await quickFind.fill('');await j.action(page.getByRole('button',{name:'Close find',exact:true}));await j.capture('deals')
  const views=await exerciseViews(page,j);views.additional=await additionalViews(page,j,h.origin,result.appId);await exerciseSchemaEdit(page,j,h.origin,result.appId);const csv=await exerciseCsv(page,j,h.origin,width);const templates=await exerciseTemplates(page,j,h.origin,width);await gridEdgeReview(page,j,h.origin,width);await boardBrowserJourney(page,j,h,width);await verifyRetained();await page.goto(h.origin+'/app');await homeBases(page,h.origin);await j.capture('populated-home')
  const recordTemplates=await recordTemplateBrowser(page,j,h,width)
  await findBrowserJourney(page,j,h)
  await liveBrowserJourney(page,j,h,browser,width,output)
  receipts.push({views,templates,recordTemplates,csv,width,baseId:result.appId,companyId:company.id,pageErrors:j.errors,checkpoints:j.checkpoints})
  await context.close()
 }
 const aiCounts={};for(const table of ['execution_model_calls','operation_model_tasks','operation_model_usage','construction_model_tasks','launch_analyses']){aiCounts[table]=(await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n;assert.equal(aiCounts[table],0,`${table}: ordinary records must not call a model`)}
 await writeFile(path.join(output,'ai-counts.json'),JSON.stringify(aiCounts,null,2));
 await writeFile(path.join(output,'results.json'),JSON.stringify(receipts,null,2));console.log(JSON.stringify({passed:receipts,evidence:output}))
}catch(error){if(activePage){try{await activePage.screenshot({path:path.join(output,'failure.png'),fullPage:false,timeout:5000});await writeFile(path.join(output,'failure.html'),await activePage.content())}catch{console.warn('Failure screenshot unavailable; retaining the original journey error.')}}throw error}finally{await browser?.close();await h?.close()}
}
