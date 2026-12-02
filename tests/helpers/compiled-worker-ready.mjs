import {setTimeout as delay} from 'node:timers/promises'
import {observeChild} from '../../scripts/evidence/runtime-child.mjs'

/** Wait for this child's assigned listener and then for its real health door. */
export function observeCompiledWorker(child, request=fetch){
 const capture=observeChild(child)
 async function ready(){
  const deadline=performance.now()+120_000
  while(!capture.drained&&performance.now()<deadline){
   const origin=/^Emitted Worker listening at (http:\/\/127\.0\.0\.1:\d+)\/?\r?$/m.exec(capture.streams.stdout)?.[1]
   if(origin){
    const signal=AbortSignal.timeout(Math.min(5000,Math.max(1,Math.ceil(deadline-performance.now()))))
    try{
     const response=await request(`${origin}/health`,{signal})
     await response.arrayBuffer()
     if(response.status===200)return origin
    }catch(error){
     if(!signal.aborted&&!(error instanceof TypeError))throw error
    }
   }
   await delay(100)
  }
  throw new Error(`Local Cloudflare Worker did not become healthy.\n${capture.output()}`,{cause:capture.spawnError})
 }
 return {output:capture.output,ready}
}
