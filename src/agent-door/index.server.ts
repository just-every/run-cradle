import { createAgentDoor } from '../../vendor/base/modules/agent-door/index.ts'
import { ACCESS_REVOCATION_PATH } from '../../vendor/base/modules/agent-access-revocation/index.ts'
import { createBusinessSettings } from '../../vendor/base/modules/business-settings/index.ts'
import { normalizeEmail } from '../../vendor/base/modules/operator-auth/index.mjs'
import type { Trust } from '../../vendor/base/modules/agent-door/types'
import type { Platform } from '../core/platform'
import type { Runtime } from '../core/app/composition/runtime.server'
import { createCradlePeople } from './people.server'
import { createNativeAgentContext } from './context.server'
import { createCradleRecordTools } from './records.server'
import { createCradleLaunchReadTools } from './launch-read.server'

export const CRADLE_SPECIALIST = 'operations app steward'
export const isAgentDoorPath = (path: string) => path === '/mcp' || path === '/agents' || path.startsWith('/agents/')
  || path === '/api/rer/agent-policy' || path === '/api/rer/business-settings'
  || path === '/api/rer/agent-decisions'
  || path === ACCESS_REVOCATION_PATH
  || path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp'

/** Reuse the installation's signed owner-claim trust, including its exact origin. */
function installationTrust(platform: Platform): Trust | null {
  const env = platform.bindings
  const values = [env.RER_OWNER_CLAIM_ISSUER, env.RER_OWNER_CLAIM_INSTALLATION_ID, env.RER_OWNER_CLAIM_APP_ORIGIN, env.RER_OWNER_CLAIM_PUBLIC_KEYS]
  if (values.every(value => !value)) return null
  if (values.some(value => !value) || env.RER_OWNER_CLAIM_APP_ORIGIN !== env.APP_ORIGIN) throw new Error('Agent door needs the installation owner-claim trust and canonical origin.')
  const publicKeys = JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS!) as Record<string, JsonWebKey>
  if (!publicKeys || Array.isArray(publicKeys) || !Object.keys(publicKeys).length) throw new Error('Agent door public key ring is unconfigured.')
  return { issuer: env.RER_OWNER_CLAIM_ISSUER!, installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID!, appOrigin: env.APP_ORIGIN!, publicKeys }
}

export function createCradleAgentDoor(platform: Platform, runtime: Runtime) {
  const db = platform.bindings.DB, origin = platform.auth.configuration.appOrigin
  const people = createCradlePeople({ db, baseAuth: platform.auth.configuration.base! })
  const trust = installationTrust(platform)
  const native = createNativeAgentContext(db)
  const records = createCradleRecordTools(runtime, native)
  const launchReads = createCradleLaunchReadTools(runtime, native)
  const door = createAgentDoor({ seed: 'cradle', name: 'Cradle', specialist: CRADLE_SPECIALIST,
    capabilities: ['tools', 'policy', 'pause', 'audit', 'idempotency'],
    db, origin, trust, people, tools: [...records.tools, ...launchReads.tools],
    notTools: [
      { clauses: ['OWN-001'], reason: 'installation' },
      { clauses: ['RECORDS-005', 'RECORDS-006'], reason: 'import-door' },
      { clauses: ['WEBHOOK-USER-001'], reason: 'connector' },
    ],
  })
  const settings = createBusinessSettings({ db, business: { settings: 1, values: ['display_name'] },
    trust: trust ? { v: 1, issuer: trust.issuer, audience: trust.appOrigin, subject: trust.installationId, keys: trust.publicKeys, email: normalizeEmail(platform.bindings.OWNER_EMAIL) } : null,
  })
  return {
    ...door,
    async handle(request: Request) {
      const path = new URL(request.url).pathname
      if (path === '/api/rer/business-settings') return settings.handle(request)
      return door.handle(request)
    },
  }
}
