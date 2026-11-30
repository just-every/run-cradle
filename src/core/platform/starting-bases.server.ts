import type { PlatformBindings } from './bindings'
import type { Principal, RequestContext } from '../../domains/authority/ports'
import type { SchemaDraft } from '../../domains/records/manual/contracts'
import { createPlatform } from './index'
import { createLaunchFoundation } from '../app/composition/launch.server'
import { createManualSchemas } from '../../domains/records/manual/service.server'
import { startingTemplateIds } from '../../domains/records/starting-bases'
import { templateBase } from '../../ui/records/schema/templates'
import { createUlid } from '../shared/ids'

type Storage = { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }
type Recorded = string | { pending: SchemaDraft }

/** The window opens when first-owner initialization runs and closes after the owner's first session claims:
 * a later deploy that names templates never adds bases to a workspace already in use. */
export const STARTING_BASES_WINDOW = 'starting-bases'

/** Adopt each template WORKSPACE_TEMPLATES names as a base the first owner owns, with the owner's current session,
 * through the ordinary schema preview and adoption: the same authority as picking the template by hand.
 * The draft is recorded before adoption and its base after, so a retry adopts the same base ID at most once.
 * A restored installation keeps the bases its archive carried. */
export async function claimStartingBases(env: PlatformBindings, storage: Storage, principal: Principal, restored: boolean) {
  for (const id of startingTemplateIds(env.WORKSPACE_TEMPLATES)) {
    const key = `starting-base:${id}`, recorded = await storage.get<Recorded>(key)
    if (typeof recorded === 'string') continue
    if (restored) { await storage.put(key, 'restored'); continue }
    const draft = recorded?.pending ?? templateBase(id)
    if (recorded && await env.DB.prepare('SELECT 1 FROM manual_record_bases WHERE id=?').bind(draft.appId).first()) { await storage.put(key, draft.appId); continue }
    await storage.put(key, { pending: draft })
    const ctx: RequestContext = { principal, requestId: createUlid(), now: new Date().toISOString(), ingress: 'http' }
    // A fresh foundation per base reads the schemas the previous adoption added.
    const foundation = await createLaunchFoundation(createPlatform(env))
    const manual = createManualSchemas(env.DB, foundation.policy, foundation.admission, foundation.descriptors)
    const preview = await manual.preview(ctx, draft)
    await manual.adopt(ctx, createUlid(), preview.id)
    await storage.put(key, draft.appId)
  }
}
