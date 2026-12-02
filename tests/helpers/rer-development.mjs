import {hasRuntimeBindings} from './rer-data-fixture.mjs'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {availableMachine} from './available-machine.mjs'
import {checkoutDevKey} from './dev-gate.mjs'
import {observeChild} from '../../scripts/evidence/runtime-child.mjs'

const running=new WeakSet()
/** Check the public dev protocol without redeeming its automatic sign-in link. */
export async function withRerDevelopment(copy,origin,run){
 if(running.has(copy)||hasRuntimeBindings(copy.source))return run()
 await availableMachine()
 const app=spawn('perl',['-e','setpgrp(0,0); exec @ARGV','--',process.execPath,'node_modules/@runeditrun/rer/bin/rer.mjs','dev','--non-interactive','--json'],{cwd:copy.source,stdio:['ignore','pipe','pipe'],env:copy.environment})
 console.log('OWNED_DEV_PID '+app.pid)
 const capture=observeChild(app)
 const ready=()=>capture.events.find(event=>event.event==='ready'&&event.url===origin)
 try{
  // Real dev startup can take up to the launcher's ten-minute window under load.
  const deadline=performance.now()+10*60_000
  while(!ready()&&!capture.drained&&performance.now()<deadline)await delay(100)
  const event=capture.events.find(event=>event.event==='error'),code=event?.code
  const cause=/HTTP (\d{3}) \(([a-z_]+)\)/.exec(event?.message??'')
  assert.equal(app.exitCode,null,'Dev stays alive'+(code?' ('+code+')':'')+(cause?' HTTP '+cause[1]+' '+cause[2]:''))
  assert.ok(ready(),'The actual app passes health readiness')
  const open=new URL(ready().openUrl)
  assert.equal(open.origin,origin,'Dev opens this installation')
  assert.equal(open.pathname,'/__dev/key','Dev exposes the key exchange')
  assert.ok(new URLSearchParams(open.hash.slice(1)).get('rer-dev')===await checkoutDevKey(copy.source),'The open link carries this checkout’s dev key')
  running.add(copy)
  return await run()
 }finally{
  running.delete(copy)
  if(!capture.drained&&app.exitCode===null&&app.signalCode===null&&!capture.spawnError){
   process.kill(-app.pid,'SIGTERM')
   const timer=setTimeout(()=>{try{process.kill(-app.pid,'SIGKILL')}catch{}},5000)
   try{await capture.close}finally{clearTimeout(timer)}
  }
  await capture.close
  await copy.log.writeFile(capture.output())
  console.log('RECOVERY_COMMAND '+JSON.stringify({installation:copy.source,program:'node',args:['node_modules/@runeditrun/rer/bin/rer.mjs','dev','--non-interactive','--json'],exitCode:app.exitCode}))
 }
}
