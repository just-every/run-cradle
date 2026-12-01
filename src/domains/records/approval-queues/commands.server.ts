import {z} from 'zod'
import type {CommandInput, Json} from '../../../contracts/primitives'
import type {CommandRegistry} from '../../../core/registry/commands'
import {canonicalHash} from '../../admission/canonical'
import {AdmissionError} from '../../admission/errors'
import type {AdmissionPlan} from '../../admission/ports'
import {and, eq, exists} from '../../admission/sql.server'
import type {RequestContext} from '../../authority/ports'
import type {createCommentService} from '../../evidence/comments.server'
import type {createRecordWriter} from '../change.server'
import {idSchema, refSchema} from '../validators'
import {approvalQueueDefinition} from './definition'
import type {createApprovalQueues} from './service.server'

const version = z.number().int().positive()
const saveInput = z.object({
  appId: idSchema, entityId: idSchema, id: idSchema.optional(), version: version.optional(),
  definition: approvalQueueDefinition,
}).strict().refine(input => !!input.id === !!input.version, 'An existing queue requires its version.')
const runInput = z.object({ref: refSchema, queueId: idSchema, queueVersion: version, actionId: idSchema}).strict()

export function registerApprovalQueueCommands(registry: CommandRegistry, queues: ReturnType<typeof createApprovalQueues>,
                                              writer: ReturnType<typeof createRecordWriter>,
                                              comments: ReturnType<typeof createCommentService>) {
  function register<T>(action: string, input: z.ZodType<T>, app: (input: T) => string,
                       prepare: (ctx: RequestContext, command: CommandInput<T>, hash: string) => Promise<AdmissionPlan<unknown>>) {
    const envelope = z.object({
      commandId: idSchema, input, expected: z.array(z.object({ref: refSchema, version}).strict()).max(1),
    }).strict()
    const hash = (command: CommandInput<T>) => canonicalHash({action, input: command.input, expected: command.expected})
    registry.register({
      action, description: action === 'approval-queue.save' ? 'Save a record approval queue.' : 'Run a configured approval action.',
      input: envelope, inputSchema: z.toJSONSchema(envelope) as Json, visible: async () => true,
      replayIdentity: async (_ctx, command) => ({appId: app(command.input), canonicalInputHash: await hash(command)}),
      prepare: async (ctx, command) => prepare(ctx, command, await hash(command)),
    })
  }

  register('approval-queue.save', saveInput, input => input.appId, async (ctx, command, hash) => {
    const action = 'approval-queue.save'
    const prepared = await queues.configurations.prepare(ctx, command, hash)
    return {
      commandId: command.commandId, action, appId: command.input.appId, canonicalInputHash: hash,
      permit: {...prepared.permit, action}, guards: prepared.guards, mutations: [prepared.mutation],
      audit: [{action, subject: null, changes: [], sourceIds: [], personalContentRefs: []}],
      events: [], outbox: [], committedResult: prepared.next,
    }
  })

  register('approval-queue.run', runInput, input => input.ref.appId, async (ctx, command, hash) => {
    const action = 'approval-queue.run'
    const {ref, queueId, queueVersion, actionId} = command.input
    const target = await queues.current(ctx, ref, queueId)
    const expected = command.expected[0]
    if (!expected || expected.ref.appId !== ref.appId || expected.ref.entityId !== ref.entityId || expected.ref.recordId !== ref.recordId)
      throw new AdmissionError('validation', 'The current record revision is required.')
    // Check queue membership against the pre-action row. The ordinary writer checks
    // base policy against both versions, so the patch can move a row out of the queue.
    const membership = and(target.restricted.rowPredicate, eq(target.descriptor.table, target.descriptor.idColumn, ref.recordId))
    const matching = await queues.matches(ctx, target, ref)
    if (!matching) throw new AdmissionError('not_found', 'Record not found in this approval queue.')
    if (target.queue.version !== queueVersion)
      throw new AdmissionError('version_conflict', 'This queue changed. Reload it before choosing an action.', target.queue.version)
    const selected = target.queue.definition.actions.find(item => item.id === actionId)
    if (!selected) throw new AdmissionError('forbidden', 'This action is not available in this queue.')
    const {permit, patch} = await queues.permits(ctx, target, selected, expected, hash, command.commandId)
    const change = await writer.prepareChange(ctx, target.scope, {ref, expectedVersion: expected.version, changes: selected.changes})
    const comment = await comments.prepareAdd(ctx, {
      commandId: command.commandId, expected: [expected], input: {subject: ref, body: selected.comment, mentions: []},
    })
    return {
      commandId: command.commandId, action, appId: ref.appId, canonicalInputHash: hash, permit,
      guards: [exists(target.descriptor.table, membership), ...patch.guards, ...change.guards, ...comment.guards, ...comment.permit.guards],
      mutations: [...patch.reservationMutations, ...change.mutations, ...comment.mutations, ...comment.permit.reservationMutations],
      audit: [...change.audit, ...comment.audit, {action, subject: ref, changes: [], sourceIds: [], personalContentRefs: []}],
      events: comment.events, outbox: comment.outbox, committedResult: {ref, version: change.next.version},
      changed: [{ref, version: change.next.version}],
    }
  })

}
