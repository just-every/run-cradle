import {recordsBrowserWidths} from './helpers/records-browser-widths.mjs'
import {browserFailureDiagnostic} from './helpers/browser-failure-diagnostic.mjs'
import {chatProviderBrowser} from './helpers/chat-provider-browser.mjs'
import {slackAppBrowser} from './helpers/slack-app-browser.mjs'
import {slackAppNetworkEdge} from './helpers/slack-app-network-edge.mjs'
import {warehouseBrowser} from './helpers/warehouse-browser.mjs'
import {smsBrowser} from './helpers/sms-browser.mjs'
import {twilioEdge} from './helpers/sms-journey.mjs'
import {automationTriggerBrowser} from './helpers/automation-trigger-browser.mjs'
import {automationFormBrowser} from './helpers/automation-form-browser.mjs'
import {automationControlBrowser} from './helpers/automation-control-browser.mjs'
import {automationFailureBrowser} from './helpers/automation-failure-browser.mjs'
import {userInfo} from 'node:os'
import {execFileSync} from 'node:child_process'
import {browserCookies} from './helpers/session-cookies.mjs'
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {chromium} from '@playwright/test'
import {contract} from './contract.mjs'
import {userAutomationRuntime} from './helpers/user-automation-runtime.mjs'
import {recordsJourney} from './helpers/records-browser-journey.mjs'
import {userKeyBrowser} from './helpers/user-key-browser.mjs'
import {userAutomationBrowser} from './helpers/user-automation-browser.mjs'
import {createRecordAutomationFixture} from './helpers/automation-create-record.mjs'

contract('AUTO-USER-003','the owner configures Create record and opens its result on desktop and phone',async()=>{
 let h,browser
 try{
  h=await userAutomationRuntime(0)
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  for(const width of recordsBrowserWidths()){
   const {appId,source,destination,sourceName,status,create}=await createRecordAutomationFixture(h)
   const context=await browser.newContext({viewport:{width,height:900}})
   try{
    await context.addCookies(browserCookies(h.cookie,h.origin))
    const page=await context.newPage(),name=`Create an order at ${width}`
    await page.goto(h.origin+'/app/automations')
    await page.waitForFunction(()=>window.__TSR_ROUTER__?.state.location.pathname==='/app/automations')
    const panel=page.getByRole('region',{name:'Record automations'})
    await panel.getByLabel(/^Application/).selectOption(appId)
    await panel.getByLabel(/^Record type/).selectOption(source)
    await panel.getByRole('button',{name:'New automation',exact:true}).click()
    const form=panel.getByRole('form',{name:'Automation definition'})
    await form.getByLabel('Automation name').fill(name)
    await form.getByLabel('Action',{exact:true}).selectOption('create_record')
    await form.getByLabel('Destination table').selectOption(destination)
    const orderName=form.getByRole('group',{name:'Order name'})
    await orderName.getByLabel('Value source').selectOption('field')
    await orderName.getByLabel('Trigger field').selectOption(sourceName)
    await form.getByLabel('Add field mapping').selectOption(status)
    await form.getByRole('group',{name:'Order status'}).getByLabel('Fixed value').fill('Ready to review')
    const saved=page.waitForResponse(response=>response.url().endsWith('/api/user-automations')&&response.request().method()==='POST')
    await form.getByRole('button',{name:'Save automation',exact:true}).click()
    assert.equal((await saved).status(),201)
    const requestName=`Request for a purchase order ${width}`,trigger=await create(requestName)
    await h.tick(trigger.commandId)
    await panel.getByRole('button',{name:`Run history for ${name}`,exact:true}).click()
    const created=panel.getByRole('link',{name:'Open created record',exact:true})
    assert.match(await created.getAttribute('href'),new RegExp(`^/app/records/${appId}/${destination}/`))
    await created.click()
    await page.getByRole('heading',{name:requestName,exact:true}).waitFor()
    await page.getByText('Ready to review',{exact:true}).waitFor()
   }finally{await context.close()}
  }
 }finally{await browser?.close();await h?.close()}
})

contract('AUTOMATIONS-USER-UI-001','[AUTO-USER-005] [AUTO-USER-006] [AUTO-USER-004] [AUTO-USER-002] owners issue and revoke keys, edit record automations and inspect real completed runs on desktop and phone',async()=>{
 const output=path.resolve(process.env.CRADLE_AUTOMATIONS_OUTPUT??'.private/user-automation-browser')
 await mkdir(output,{recursive:true});let h,browser,smsEdge,slackEdge
 const receipts=[]
 try {
  slackEdge=await slackAppNetworkEdge()
  smsEdge=await twilioEdge({relayUrl:slackEdge.bindings.EGRESS_RELAY_URL,secret:slackEdge.bindings.EGRESS_RELAY_SECRET})
  h=await userAutomationRuntime(0,{bindings:slackEdge.bindings,outbound:async request=>{assert.equal(request.url,slackEdge.bindings.EGRESS_RELAY_URL);const wire=await request.clone().json();if(new URL(wire.url).hostname==='slack.com')return slackEdge.outbound(request);if(['api.twilio.com','messaging.twilio.com'].includes(new URL(wire.url).hostname))return smsEdge.outbound(request);return wire.url.endsWith('/unknown')?new Response(null,{status:503}):Response.json({status:wire.url.endsWith('/safe')?429:400,headers:{},body:''})}})
  slackEdge.setOrigin(h.origin)
  assert.equal(process.env.HOME,userInfo().homedir)
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  console.log('OWNED_BROWSER_PIDS '+execFileSync('ps',['-axo','pid,ppid,comm'],{encoding:'utf8'}).split('\n').filter(line=>line.trim().split(/\s+/)[1]===String(process.pid)).join(' | '))
  for(const width of recordsBrowserWidths()) {
   const context=await browser.newContext({viewport:{width,height:width<=390?844:900}})
   try {
    await context.addCookies(browserCookies(h.cookie,h.origin))
    const page=await context.newPage(),journey=recordsJourney(page,h.origin,output,width)
    let consoleErrors=0;page.on('console',message=>{if(message.type()==='error')consoleErrors++})
    await slackAppBrowser(page,h,journey,width,slackEdge)
    await warehouseBrowser(page,h,journey,width)
    await smsBrowser(page,h,journey,width,smsEdge)
    await userKeyBrowser(page,h,journey,width).catch(async error=>{await browserFailureDiagnostic(page,output,`user-key-failure-${width}`);throw error})
    await userAutomationBrowser(page,h,journey,width)
    await automationFailureBrowser(page,h,journey,width,output)
    await automationControlBrowser(page,h,journey,width,output)
    await automationTriggerBrowser(page,h,journey,width,output)
    await automationFormBrowser(page,h,journey,width)
    assert.equal(consoleErrors,0,'No browser console errors')
    receipts.push({width,checkpoints:journey.checkpoints,consoleErrors})
   }finally{await context.close()}
  }
  // Network fixtures install process-wide DNS/TLS routing. Finish and close
  // the first provider before another fixture installs its own routing.
  await h.close();h=undefined
  await smsEdge.close();smsEdge=undefined
  await slackEdge.close();slackEdge=undefined
  receipts.push(...await chatProviderBrowser(browser,output))
  await writeFile(path.join(output,'results.json'),JSON.stringify(receipts,null,2))
 }finally{await browser?.close();await h?.close();await smsEdge?.close();await slackEdge?.close()}
})
