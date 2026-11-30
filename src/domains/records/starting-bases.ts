import { ZodError } from 'zod'
import { operationsTemplates } from '../../ui/records/schema/templates-operations'
import { templateBase } from '../../ui/records/schema/templates'
import { draftSchema } from './manual/contracts'
import { assertCalculationBounds } from './calculation-bounds'

/** WORKSPACE_TEMPLATES names the templates an installer (a company's agent, before the owner has signed in)
 * stages for the owner: comma-separated template IDs. Each becomes a base the owner owns, adopted by the owner's
 * first signed-in session through the ordinary schema preview and adoption. */
export const startingTemplateIds = (value: string | undefined) =>
  [...new Set((value ?? '').split(',').map(id => id.trim()).filter(Boolean))]

/** The template IDs the records template catalogue builds (templateBase); Launch is an app, not a template base. */
export const knownStartingTemplates = () => ['crm', 'projects', ...operationsTemplates.map(template => template.id)]

/** Each named template must be known and must build a schema draft adoption accepts, checked without the database,
 * so a deploy's health check stops on it instead of the owner's first session. */
export function startingTemplateFaults(value: string | undefined) {
  const known = new Set(knownStartingTemplates()), faults: string[] = []
  for (const id of startingTemplateIds(value)) {
    if (!known.has(id)) { faults.push(`${id} is not a template (known: ${[...known].join(', ')})`); continue }
    try { const draft = templateBase(id); assertCalculationBounds(draft); draftSchema.parse(draft) }
    catch (error) { faults.push(`${id} does not build a valid base: ${reason(error)}`) }
  }
  return faults
}

const reason = (error: unknown) => error instanceof ZodError
  ? error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
  : error instanceof Error ? error.message.slice(0, 300) : 'invalid'
