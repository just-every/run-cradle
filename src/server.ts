import { withDemo } from '../vendor/base/modules/demo/index.mjs'
import { OWNER_CLAIM_STATUS_PATH } from '../vendor/base/modules/demo/owner-claim-status.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from './first-run.json'
import { applyCompanyFirstRun } from './core/platform/company-first-run.server'
import { seedDemo } from './demo'
import worker from './core/app/worker'
import type { PlatformBindings } from './core/platform/bindings'
export { InstallationCoordinator } from './core/platform/installation.server'
const application = withFirstRun<PlatformBindings, typeof worker>(worker, {
  content: (firstRun as { content?: FirstRunContent }).content,
  apply: applyCompanyFirstRun,
})
export default withDemo({
  ...application,
  async fetch(request: Parameters<typeof worker.fetch>[0], env: PlatformBindings, context: ExecutionContext) {
    // Let Base verify the owner without first-run writes or a native session.
    if (new URL(request.url).pathname === OWNER_CLAIM_STATUS_PATH) return new Response(null, { status: 404 })
    return application.fetch(request, env, context)
  },
}, { seed: seedDemo })
