import { ZodError } from 'zod'
import { operationsTemplates } from '../../ui/records/schema/templates-operations'
import { templateBase } from '../../ui/records/schema/templates'
import { draftSchema } from './manual/contracts'
import { assertCalculationBounds } from './calculation-bounds'
import { checkNewBaseDraft } from './manual/draft-checks'

/** WORKSPACE_TEMPLATES names the templates an installer (a company's agent, before the owner has signed in)
 * stages for the owner: comma-separated template IDs. Each becomes a base the owner owns, adopted by the owner's
 * first signed-in session through the ordinary schema preview and adoption. */
export const startingTemplateIds = (value: string | undefined) =>
  [...new Set((value ?? '').split(',').map(id => id.trim()).filter(Boolean))]

/** The template IDs the records template catalogue builds (templateBase); Launch is an app, not a template base. */
export const knownStartingTemplates = () => ['crm', 'projects', ...operationsTemplates.map(template => template.id)]

/** The cheap per-request configuration check: every named ID is a template. */
export function unknownStartingTemplates(value: string | undefined) {
  const known = new Set(knownStartingTemplates())
  return startingTemplateIds(value).filter(id => !known.has(id))
}

/** The health check's: each named template builds a base that adoption's database-free checks accept, so a
 * template adoption would refuse stops the deploy instead of the owner's first session. */
export function startingTemplateFaults(value: string | undefined) {
  // Templates are code: one isolate builds each WORKSPACE_TEMPLATES value once.
  const key = value ?? ''
  let faults = builtFaults.get(key)
  if (!faults) { faults = buildFaults(key); builtFaults.set(key, faults) }
  return faults
}
const builtFaults = new Map<string, Promise<string[]>>()

async function buildFaults(value: string) {
  const faults: string[] = []
  for (const id of startingTemplateIds(value)) {
    if (unknownStartingTemplates(id).length) continue
    try { const draft = templateBase(id); assertCalculationBounds(draft); await checkNewBaseDraft(draftSchema.parse(draft)) }
    catch (error) { faults.push(`WORKSPACE_TEMPLATES (${id} does not build a valid base: ${startingTemplateReason(error)})`) }
  }
  return faults
}

export const startingTemplateReason = (error: unknown) => error instanceof ZodError
  ? error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
  : error instanceof Error ? error.message.slice(0, 300) : 'invalid'
