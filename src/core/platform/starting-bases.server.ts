import type { PlatformBindings } from './bindings'
import type { Principal, RequestContext } from '../../domains/authority/ports'
import { createPlatform } from './index'
import { createLaunchFoundation } from '../app/composition/launch.server'
import { createManualSchemas } from '../../domains/records/manual/service.server'
import { startingTemplateIds } from '../../domains/records/starting-bases'
import { templateBase } from '../../ui/records/schema/templates'
import { createUlid } from '../shared/ids'

type Storage = { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }

/** Adopt each template WORKSPACE_TEMPLATES names as a base the first owner owns, with his current session,
 * through the ordinary schema preview and adoption: the same authority as picking the template himself.
 * Each adopted template is recorded, so a retry never makes a second base and a base he later deletes stays deleted.
 * A restored installation keeps the bases its archive carried. */
export async function claimStartingBases(env: PlatformBindings, storage: Storage, principal: Principal, restored: boolean) {
  for (const id of startingTemplateIds(env.WORKSPACE_TEMPLATES)) {
    const key = `starting-base:${id}`
    if (await storage.get(key)) continue
    if (restored) { await storage.put(key, 'restored'); continue }
    const now = new Date().toISOString()
    const ctx: RequestContext = { principal, requestId: createUlid(), now, ingress: 'http' }
    // A fresh foundation per base reads the schemas the previous adoption added.
    const foundation = await createLaunchFoundation(createPlatform(env))
    const manual = createManualSchemas(env.DB, foundation.policy, foundation.admission, foundation.descriptors)
    const draft = templateBase(id)
    const preview = await manual.preview(ctx, draft)
    await manual.adopt(ctx, createUlid(), preview.id)
    await storage.put(key, draft.appId)
  }
}
