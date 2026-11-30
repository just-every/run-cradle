import { operationsTemplates } from '../../ui/records/schema/templates-operations'

/** WORKSPACE_TEMPLATES names the templates an installer (a company's agent, before the owner has signed in)
 * stages for the owner: comma-separated template IDs. Each becomes a base the owner owns, adopted by his first
 * signed-in session through the ordinary schema preview and adoption. */
export const startingTemplateIds = (value: string | undefined) =>
  [...new Set((value ?? '').split(',').map(id => id.trim()).filter(Boolean))]

/** The template IDs the records template catalogue builds (templateBase); Launch is an app, not a template base. */
export const knownStartingTemplates = () => ['crm', 'projects', ...operationsTemplates.map(template => template.id)]

export function unknownStartingTemplates(value: string | undefined) {
  const known = new Set(knownStartingTemplates())
  return startingTemplateIds(value).filter(id => !known.has(id))
}
