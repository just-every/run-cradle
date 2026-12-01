import {AdmissionError} from '../../admission/errors'
import {trustedPredicate} from '../../admission/sql.server'
import {requireBaseAuthor} from '../manual/base-access.server'
import type {RequestContext} from '../../authority/ports'
import type {EntityDescriptor} from '../descriptors.server'
import {portableApprovalQueueSchema, validatePortableApprovalQueue} from './approval-queues'

export async function captureApprovalQueues(db: D1Database, ctx: RequestContext, appId: string, descriptors: readonly EntityDescriptor[]) {
  const expression = `(SELECT COALESCE(json_group_array(json_object(
    'id',id,'tableId',entity_id,'version',version,'definition',json(definition_json))), '[]')
    FROM (SELECT * FROM record_approval_queues WHERE app_id=? ORDER BY id))`
  const capture = await db.prepare(`SELECT ${expression} AS snapshot`).bind(appId).first<{snapshot: string}>()
  const queues = portableApprovalQueueSchema.array().parse(JSON.parse(capture!.snapshot))
  const access = queues.length ? await requireBaseAuthor(db, ctx, appId) : null
  const tables = new Map(descriptors.map(descriptor => [descriptor.schema.id, descriptor]))
  for (const queue of queues) {
    const descriptor = tables.get(queue.tableId)
    if (!descriptor)
      throw new AdmissionError('validation', 'An approval queue refers to a table outside the current schema.')
    try {
      validatePortableApprovalQueue(queue, descriptor.schema.fields)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      throw new AdmissionError('validation', `Update the approval queue “${queue.definition.name}” before exporting: ${error.message}`)
    }
  }
  return {queues, guards: [...access?.guards ?? [], trustedPredicate(`${expression}=?`, [appId, capture!.snapshot])]}
}
