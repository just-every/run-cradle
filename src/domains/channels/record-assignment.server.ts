import type { Ref } from '../../contracts/primitives'
import type { RequestContext } from '../authority/ports'
import { AdmissionError } from '../admission/errors'
import { trustedPredicate } from '../admission/sql.server'
import { AuthorityError } from '../authority/errors'
import type { EntityRegistry } from '../authority/scope.server'
import { automationRecipient } from '../automations/recipients.server'
import type { RecordAssignmentDelivery } from '../records/assignment-effects.server'
import { createChannelsIntegration } from './integration.server'
import type { ChannelEffects } from './ports'

const eventPrefix = ({appId, entityId, recordId}: Ref) => `record-assigned:${appId}:${entityId}:${recordId}:`
const words = (value: string) => value.trim().replace(/\s+/g, ' ')

export function createRecordAssignmentDelivery(db: D1Database, entities: EntityRegistry, appOrigin: string): RecordAssignmentDelivery {
  return async (ctx, {ref, version, row, recipients, title}) => {
    const effects: ChannelEffects = {guards: [], mutations: []}
    const actorId = ctx.principal.humanId ?? ctx.principal.id
    const actor = await db.prepare('SELECT name FROM operators WHERE id=?').bind(actorId).first<{name: string}>()
    const name = actor?.name ? words(actor.name) : 'An automation'
    const href = new URL(`/app/records/${ref.appId}/${ref.entityId}/${ref.recordId}`, appOrigin).href
    for (const [operatorId, fields] of recipients) {
      let recipient
      try {
        recipient = await automationRecipient(db, entities, ctx, {...ref, operatorId}, {projectedRow: row})
      } catch (error) {
        if (error instanceof AuthorityError && error.code === 'forbidden') continue
        throw error
      }
      const visible = fields.filter(field => recipient.readableFields.includes(field.id))
      if (!visible.length) continue
      const recordTitle = title && recipient.readableFields.includes(title.fieldId) ? title : undefined
      const contentFields = [...new Set([...visible.map(field => field.id), ...(recordTitle ? [recordTitle.fieldId] : [])])].sort()
      const eventId = `${eventPrefix(ref)}${version}:${contentFields.join(',')}`
      const record = recordTitle ? `“${words(recordTitle.value)}”` : 'a record'
      const labels = visible.map(field => `“${words(field.label)}”`).join(', ')
      const channels = createChannelsIntegration(db, async () => ({
        guards: [recipient.guard],
        title: 'You were assigned to a record',
        body: `${name} added you to ${labels} on ${record}.\n\n${href}`,
      }))
      const result = await channels.notification(ctx, {
        kind: 'record-assigned', operatorId, campaignId: null, subjectId: ref.recordId, eventId,
        appId: ref.appId, subjectType: ref.entityId,
      })
      effects.guards.push(...result.guards)
      effects.mutations.push(...result.mutations)
    }
    return effects
  }
}

/** The event retains which fields authorized the stored assignment text. */
export async function recordAssignmentContent(db: D1Database, ref: Ref, notificationId: string, operatorId: string, notificationVersion: number) {
  const prefix = eventPrefix(ref)
  // Coalescing updates the unread notice and appends its event in one commit.
  // Check that the selected event describes the same version as the stored text.
  const event = await db.prepare(`SELECT e.event_id FROM channel_events e JOIN notifications n ON n.id=e.notification_id
    WHERE n.id=? AND e.operator_id=? AND n.version=? AND instr(e.event_id,?)=1
    ORDER BY CAST(substr(e.event_id,?) AS INTEGER) DESC LIMIT 1`)
    .bind(notificationId, operatorId, notificationVersion, prefix, prefix.length + 1).first<{event_id: string}>()
  if (!event) return null
  const [version, fields] = event.event_id.slice(prefix.length).split(':')
  const fieldIds = fields?.split(',')
  if (!version || !/^[1-9][0-9]*$/.test(version) || !fieldIds?.every(id => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id))) return null
  return {
    fieldIds,
    guard: trustedPredicate('EXISTS(SELECT 1 FROM channel_events WHERE event_id=? AND notification_id=? AND operator_id=?)',
      [event.event_id, notificationId, operatorId]),
  }
}

export class AssignmentMailUnavailable extends AdmissionError {
  constructor() {
    super('forbidden', 'The assignment email is no longer available to its recipient.')
  }
}

export async function assignmentRecipientGuards(db: D1Database, entities: EntityRegistry | undefined, ctx: RequestContext,
  input: { ref: Ref; notificationId: string; operatorId: string; notificationVersion: number }) {
  if (!entities) throw new AdmissionError('unconfigured', 'Assignment delivery needs the current record registry.')
  const {ref, notificationId, operatorId, notificationVersion} = input
  const content = await recordAssignmentContent(db, ref, notificationId, operatorId, notificationVersion)
  if (!content) throw new AssignmentMailUnavailable()
  try {
    const recipient = await automationRecipient(db, entities, ctx, {...ref, operatorId}, {requiredFields: content.fieldIds})
    return [content.guard, recipient.guard]
  } catch (error) {
    if (error instanceof AuthorityError && error.code === 'forbidden') throw new AssignmentMailUnavailable()
    throw error
  }
}
