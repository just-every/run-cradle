import { sharedViewAction, sharedViewDocumentStatus, sharedViewPrefix } from '../../domains/records/view-share/contracts'
import {guestBoundary} from '../../domains/authority/guest-boundary.server'
import {companyResponse,isCompanyRequest} from '../../domains/company-identity/http.server'
import {localRuntimeBindings} from '../platform/local-auth.server'
import {firstRunResponse} from '../features/setup/server'
import {editorConfigResponse,editorDocumentHeaders} from '../features/editor/server'
import {signedOwnerClaim} from '../platform/owner-claim.server'
import { localKeyResponse } from '../platform/local-key.server'
import { dependencyResponse, isDependencyRequest } from '../platform/dependencies.server'
import { createBaseAuth, createAuthHandler, ownerMailProofResponse } from '../platform/base-auth.server'
export { InstallationCoordinator } from '../platform/installation.server'
import { createRuntimeEvents } from './composition/events.server'
import { createRuntime } from './composition/runtime.server'
import { errorResponse } from '../registry/errors.server'
import { createUlid } from '../shared/ids'
import { configurationFaults } from '../platform/configuration'
import { checkHealth, isHealthMessage } from '../platform/health'
import start from '@tanstack/react-start/server-entry'
import { createSessionReader } from '../features/session/service'
import { createPlatform } from '../platform'
import { currentApplication, currentComposition } from './application-cache.server'
import { isAgentDoorPath } from '../../agent-door/index.server'
import { nativeMachineCredential } from '../../domains/authority/machine.server'
import { installedHomeResponse } from './installed-home.server'
import { noTransformDocument } from './document-cache.server'
import { publicFormPath, turnstileOrigin } from '../../domains/records/public-forms/contracts'
import type { AppEnv } from './types'

export const isHonoRequest = (path: string) => sharedViewAction.test(path) || path === '/mcp' || path.startsWith('/oauth/') || path.startsWith('/webhooks/') || path === '/health' || path === '/api' || path.startsWith('/api/') || path === '/auth' || path.startsWith('/auth/')

export default {
  async fetch(request, bindings, executionContext) {
    try {
    bindings = localRuntimeBindings(bindings)
    const url = new URL(request.url)
    if (bindings.APP_ORIGIN) {
      try {
        const expected = new URL(bindings.APP_ORIGIN).host
        if (url.host !== expected || (request.headers.has('host') && request.headers.get('host') !== expected)) return new Response('Not found', { status: 404 })
      } catch { return Response.json({ error: { code: 'unconfigured', message: 'APP_ORIGIN is invalid.' } }, { status: 503 }) }
    }
    const path = url.pathname
    // Native keys keep the existing MCP tool names and scopes. Signed Business
    // credentials and the shared discovery, policy and person routes use Base.
    const nativeMcp = path === '/mcp' && nativeMachineCredential.test(request.headers.get('authorization') ?? '')
    if (isAgentDoorPath(path) && !nativeMcp) {
      const response = await (await currentComposition(bindings)).runtime.agentDoor.handle(request)
      if (response) return response
    }
    if(path==='/api/editor/config')return request.method==='GET'?editorConfigResponse(request,bindings):new Response(null,{status:405,headers:{allow:'GET','cache-control':'no-store'}})
    const claim = await signedOwnerClaim(request,bindings)
    if (claim) return claim
    const keyExchange = await localKeyResponse(request, bindings)
    if (keyExchange) return keyExchange
    if (path === '/health') {
      const health = await checkHealth(bindings)
      return Response.json(health.status === 'ok' ? { status: 'ok', database: 'available', ...(bindings.RER_VERSION ? {ok:true,deployment:{sourceSha:bindings.RER_DEPLOY_SOURCE,fingerprint:bindings.RER_DEPLOY_FINGERPRINT,versionId:bindings.RER_VERSION.id}} : {}) } : health, { status: health.status === 'ok' ? 200 : 503 })
    }
    if (isCompanyRequest(path)||path==='/auth/settings/identity') {
      const response=await companyResponse(request,bindings,createBaseAuth(bindings))
      if(response)return response
    }
    if (isDependencyRequest(path)) {
      const response = await dependencyResponse(request, bindings, createBaseAuth(bindings))
      if (response) return response
    }
    const proof = await ownerMailProofResponse(request, bindings)
    if (proof) return proof
    if (path.startsWith('/auth/') && !['/auth/capabilities','/auth/request','/auth/csrf','/auth/sign-out','/auth/sessions'].includes(path) && !/^\/auth\/sessions\/[^/]+\/revoke$/.test(path)) {
      const base=createBaseAuth(bindings)!
      const response=await createAuthHandler(base)(request)
      if (response) return response
    }
    // Public document assets must remain available while sign-in explains configuration.
    if (path.startsWith('/assets/') || path.startsWith('/fonts/') || path === '/favicon.ico' || path === '/apple-touch-icon.png' || path === '/brand/mark.svg' || path === '/brand/band.svg' || path === '/brand/app-192.png' || path === '/brand/app-512.png' || path === '/manifest.webmanifest' || path === '/service-worker.js' || path === '/rer-theme.css' || path === '/company-identity.css' || (import.meta.env.DEV && (path === '/@vite/client' || path === '/@id/virtual:tanstack-start-dev-client-entry' || path.startsWith('/@id/__x00__virtual:cradle-docs') || path.startsWith('/src/') || path.startsWith('/node_modules/.vite/deps/') || path.startsWith('/node_modules/.pnpm/') || path === '/@react-refresh' || path === '/@tanstack-start/styles.css'))) return bindings.ASSETS.fetch(request)
    // Sign-in must explain missing email setup even while the private app is unavailable.
    const missing = configurationFaults(bindings).filter(fault=>!(['/signin','/auth/request'].includes(path)&&fault.startsWith('MAIL_')))
    if (path !== '/health' && missing.length) return Response.json({ error: { code: 'unconfigured', message: 'Required installation configuration is missing or invalid.', missing } }, { status: 503 })
    const platform = createPlatform(bindings)
    if(path.startsWith('/api/')||path.startsWith('/app')||path.startsWith('/auth/')||path.startsWith('/_serverFn/')){
      const guestResponse=await guestBoundary(request,platform)
      if(guestResponse)return guestResponse
    }
    if (isHonoRequest(path)) return (await currentApplication(bindings)).fetch(request, bindings, executionContext)
    if (path === '/setup' || path === '/app' || path.startsWith('/app/')) {
      const firstRun = await firstRunResponse(request, platform)
      if (firstRun) return firstRun
      if (!await createSessionReader(platform).getIdentity(request)) return platform.auth.redirectToSignIn(request)
    }


    // The installed variant: the claim state and the Lobby at /, before the document renderer.
    const home = await installedHomeResponse(request, bindings, request => createSessionReader(platform).getIdentity(request))
    if (home) return home
    const publicForm = path.startsWith(publicFormPath + '/')
    const document=editorDocumentHeaders(await start.fetch(request),bindings,publicForm?[turnstileOrigin]:[])
    if (publicForm) {
      const headers = new Headers(document.headers)
      headers.set('cache-control', 'private, no-store, no-transform')
      headers.set('referrer-policy', 'no-referrer')
      headers.set('x-robots-tag', 'noindex, nofollow')
      // Start carries loader headers into SSR without carrying the server function's status.
      const status = headers.has('retry-after') ? 429 : document.status
      return new Response(document.body, { status, headers })
    }
    if (path.startsWith(sharedViewPrefix)) {
      const headers = new Headers(document.headers)
      const status = Number(headers.get(sharedViewDocumentStatus))
      headers.delete(sharedViewDocumentStatus)
      headers.set('cache-control', 'private, no-store')
      headers.set('referrer-policy', 'no-referrer')
      // Start's document renderer chooses its status from the router match.
      return noTransformDocument(new Response(document.body, { status: document.ok && [401, 404, 409, 429].includes(status) ? status : document.status, headers }))
    }
    if (path === '/setup') {
      const headers=new Headers(document.headers)
      headers.set('cache-control','private, no-store, no-transform')
      headers.append('vary','Cookie')
      return new Response(document.body,{status:document.status,statusText:document.statusText,headers})
    }
    // The docs header offers the workspace to an open session, so a docs document varies with the cookie.
    if (path === '/docs' || path.startsWith('/docs/')) {
      const headers=new Headers(document.headers)
      headers.append('vary','Cookie')
      return noTransformDocument(new Response(document.body,{status:document.status,statusText:document.statusText,headers}))
    }
    return noTransformDocument(document)

    } catch (error) { return errorResponse(error, createUlid(), 'runtime.fetch') }
  },
  async queue(batch, bindings) {
    let events: ReturnType<typeof createRuntimeEvents> | undefined
    for (const message of batch.messages) {
      if (isHealthMessage(message.body)) { message.ack(); continue }
      try {
        if (!events) {
          const platform = createPlatform(bindings)
          events = createRuntimeEvents(platform, await createRuntime(platform))
        }
        const body = message.body
        if (!body || typeof body !== 'object') throw new Error('Invalid queue envelope')
        if ('kind' in body && body.kind === 'cradle.channels.wake.v1') await events.channels()
        else if ('kind' in body && body.kind === 'cradle.launch.events.v1' && 'commandId' in body && typeof body.commandId==='string') await events.launch(body.commandId)
        else if ('kind' in body && body.kind === 'cradle.changes.v1' && 'commandId' in body && typeof body.commandId==='string') await events.changes(body.commandId)
        else if ('kind' in body && body.kind === 'cradle.records.automations.v1' && 'commandId' in body && typeof body.commandId==='string') await events.automations(body.commandId)
        else if ('kind' in body && body.kind === 'cradle.warehouse.wake.v1') await events.warehouse()
        else if ('kind' in body && body.kind === 'cradle.outbox.v1' && 'outboxId' in body && typeof body.outboxId === 'string') await events.dispatch(body.outboxId)
        else throw new Error('Unsupported queue envelope')
        message.ack()
      } catch { message.retry({ delaySeconds: 30 }) }
    }
  },
  async scheduled(controller, bindings) {
    const platform = createPlatform(bindings)
    const clock=()=>new Date(controller.scheduledTime)
    const events = createRuntimeEvents(platform, await createRuntime(platform,clock),clock)
    await events.scheduled()
  },
} satisfies ExportedHandler<AppEnv['Bindings']>
