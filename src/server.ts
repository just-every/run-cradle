import { withDemo } from '../vendor/base/modules/demo/index.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from './first-run.json'
import { applyCompanyFirstRun } from './core/platform/company-first-run.server'
import { seedDemo } from './demo'
import worker from './core/app/worker'
import type { PlatformBindings } from './core/platform/bindings'
export { InstallationCoordinator } from './core/platform/installation.server'
export default withDemo(withFirstRun<PlatformBindings, typeof worker>(worker, {
  content: (firstRun as { content?: FirstRunContent }).content,
  apply: applyCompanyFirstRun,
}), { seed: seedDemo })
