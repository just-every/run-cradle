/** Wait for Start to render the browser's actual route before interaction. */
export async function waitForAppDocument(page){
 await page.waitForFunction(()=>{
  const state=window.__TSR_ROUTER__?.state
  return state?.status==='idle'&&state.resolvedLocation?.pathname===location.pathname
 },undefined,{timeout:120_000})
}
