import type { PlatformBindings } from './bindings'
import type { Principal, RequestContext } from '../../domains/authority/ports'
import { createPlatform } from './index'
import { createLaunchFoundation } from '../app/composition/launch.server'
import { createManualSchemas } from '../../domains/records/manual/service.server'
import type { SchemaDraft } from '../../domains/records/manual/contracts'
import { startingTemplateIds, startingTemplateReason } from '../../domains/records/starting-bases'
import { templateBase } from '../../ui/records/schema/templates'
import { createUlid } from '../shared/ids'

export type StartingBaseStorage = { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }
type Recorded = string | { pending: string }

/** The window opens when first-owner initialization runs and closes after the owner's first session claims:
 * a later deploy that names templates never adds bases to a workspace already in use. */
export const STARTING_BASES_WINDOW = 'starting-bases'

/** Adopt each template WORKSPACE_TEMPLATES names as a base the first owner owns, with the owner's current session,
 * through the ordinary schema preview and adoption: the same authority as picking the template by hand.
 * The base ID is recorded before adoption and the base after, so a retry never adopts a template twice.
 * A restored installation keeps the bases its archive carried. */
export async function claimStartingBases(env: PlatformBindings, storage: StartingBaseStorage, principal: Principal, restored: boolean) {
  for (const id of startingTemplateIds(env.WORKSPACE_TEMPLATES)) {
    const key = `starting-base:${id}`, recorded = await storage.get<Recorded>(key)
    if (typeof recorded === 'string') continue
    if (restored) { await storage.put(key, 'restored'); continue }
    // A pending ID guards against a second adoption after one that committed; with no base it was not adopted
    // (adoption commits in one batch), so the template is rebuilt from the current source.
    if (recorded && await env.DB.prepare('SELECT 1 FROM manual_record_bases WHERE id=?').bind(recorded.pending).first()) { await storage.put(key, recorded.pending); continue }
    const draft = templateBase(id)
    await storage.put(key, { pending: draft.appId })
    const ctx: RequestContext = { principal, requestId: createUlid(), now: new Date().toISOString(), ingress: 'http' }
    try {
      await adoptStartingBase(env, ctx, draft)
    } catch (error) {
      throw new Error(`Starting template ${id} in WORKSPACE_TEMPLATES could not be adopted: ${startingTemplateReason(error)}`, { cause: error })
    }
    await storage.put(key, draft.appId)
  }
}

export async function adoptStartingBase(env: PlatformBindings, ctx: RequestContext, draft: SchemaDraft) {
  // A fresh foundation reads the schemas the previous adoption added.
  const foundation = await createLaunchFoundation(createPlatform(env))
  const manual = createManualSchemas(env.DB, foundation.policy, foundation.admission, foundation.descriptors)
  const preview = await manual.preview(ctx, draft)
  await manual.adopt(ctx, createUlid(), preview.id)
}
