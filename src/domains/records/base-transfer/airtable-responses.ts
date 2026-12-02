import { z } from 'zod'

const baseId = z.string().regex(/^app[A-Za-z0-9]{14}$/)
const userId = z.string().regex(/^usr[A-Za-z0-9]{14}$/)
export const packSchema = z.object({
 format: z.literal('airtable-api-v1'),
 baseId,
 responses: z.record(z.string(), z.string().min(1)),
}).strict()

export const permission = z.enum(['none', 'read', 'comment', 'edit', 'create', 'owner'])
const collaborator = z.object({
 userId,
 email: z.email().max(254),
 permissionLevel: permission,
})
const grants = z.object({baseCollaborators:z.array(collaborator),workspaceCollaborators:z.array(collaborator)})
const groups = z.object({baseCollaborators:z.array(z.object({groupId:z.string()})),workspaceCollaborators:z.array(z.object({groupId:z.string()}))})
const invitation = z.object({id:z.string()})
export const rosterSchema = z.object({
 id:baseId,
 name:z.string().min(1).max(120),
 sensitivityLabel:z.object({id:z.string(),name:z.string()}).nullable().optional(),
 individualCollaborators:grants.optional(),
 collaborators:grants.optional(),
 groupCollaborators:groups.optional(),
 inviteLinks:z.object({baseInviteLinks:z.array(invitation),workspaceInviteLinks:z.array(invitation).optional()}).optional(),
 interfaces:z.record(z.string(),z.object({
  id:z.string(),
  individualCollaborators:z.array(z.object({userId})).optional(),
  groupCollaborators:z.array(z.object({groupId:z.string()})).optional(),
  inviteLinks:z.array(invitation).optional(),
 })).optional(),
})
export const schemaViews = z.object({tables:z.array(z.object({
 id:z.string(),
 fields:z.array(z.object({id:z.string(),type:z.string(),options:z.object({symbol:z.string().optional(),precision:z.number().int().optional()}).optional()})),
 views:z.array(z.object({id:z.string(),type:z.string()})),
}))})
