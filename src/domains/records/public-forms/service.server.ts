import { z } from 'zod'
import { stableId } from '../../construction/source'
import { AdmissionError } from '../../admission/errors'
import type { AdmissionPort } from '../../admission/ports'
import { canonicalHash } from '../../admission/canonical'
import { signToken } from '../../authority/crypto.server'
import { readJsonBody } from '../../../core/registry/body'
import { RECORD_FORM_ENTITY_ID, RECORD_SCHEMA_ENTITY_ID } from '../contracts'
import { assertGuards } from '../fence.server'
import { cellValueSchema, idSchema } from '../validators'
import type { registerRecordFormActions } from '../form-actions.server'
import type { createRecordMetadata } from '../metadata.server'
import { publicFormPostsPerMinute, turnstileAction, turnstileOrigin, type PublicForm } from './contracts'
import { unavailable, type createPublicFormLinks } from './links.server'

const submission = z.object({
  responseId: idSchema,
  challenge: z.string().min(1).max(2048),
  values: z.record(idSchema, cellValueSchema),
}).strict()
const challengeResult = z.object({ success: z.boolean(), action: z.string().optional(), hostname: z.string().optional() })

export function createPublicFormService(d: {
  db: D1Database; links: ReturnType<typeof createPublicFormLinks>; metadata: ReturnType<typeof createRecordMetadata>
  prepare: ReturnType<typeof registerRecordFormActions>; admission: AdmissionPort
  origin: string; signingKey: string; turnstileSecret?: string
  rate: (key: string, limit: number, window: number) => Promise<void>
}) {
  async function current(publication: Awaited<ReturnType<typeof d.links.open>>) {
    try {
      const form = await d.metadata.readForm(publication.ctx, publication.link.formId)
      if (form.version !== publication.link.formVersion || form.schema.version !== publication.link.schemaVersion) return unavailable()
      return { ...publication, form }
    } catch (error) {
      if (error instanceof Error && 'code' in error && ['forbidden', 'not_found', 'schema_conflict', 'validation'].includes(String(error.code))) {
        return unavailable()
      }
      throw error
    }
  }

  async function confirmChallenge(challenge: string) {
    let result: z.infer<typeof challengeResult>
    try {
      const response = await fetch(`${turnstileOrigin}/turnstile/v0/siteverify`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({ secret: d.turnstileSecret!, response: challenge }),
      })
      if (!response.ok) throw Error('Turnstile verification failed.')
      result = challengeResult.parse(await response.json())
    } catch {
      throw new AdmissionError('provider_unavailable', 'Verification is temporarily unavailable. Try again.')
    }
    if (!result.success || result.action !== turnstileAction || result.hostname !== new URL(d.origin).hostname) {
      throw new AdmissionError('forbidden', 'Verification failed. Complete the challenge and try again.')
    }
  }

  return {
    async read(token: string): Promise<PublicForm> {
      const { form, siteKey, guard } = await current(await d.links.open(token))
      await assertGuards(d.db, [guard]).catch(() => unavailable())
      return {
        title: form.title, fields: form.fields, siteKey,
        inputs: form.fields.map(({ fieldId, label, required }) => {
          const { type, options, validation } = form.schema.fields.find(field => field.id === fieldId)!
          return { id: fieldId, type, label, required, unique: false,
            ...(options ? { options: options.map(({ id, label }) => ({ id, label })) } : {}),
            ...(type === 'rating' && validation?.max ? { validation: { max: validation.max } } : {}),
          }
        }),
      }
    },

    async submit(token: string, request: Request) {
      if (request.headers.get('origin') !== d.origin || request.headers.get('sec-fetch-site') === 'cross-site') {
        throw new AdmissionError('forbidden', 'A same-origin request is required.')
      }
      if (!request.headers.get('content-type')?.toLowerCase().match(/^application\/json(?:\s*;|$)/)) {
        throw new AdmissionError('validation', 'A JSON response is required.')
      }
      const publication = await d.links.open(token)
      // Cloudflare supplies this header. Requests without it share a bounded bucket.
      const ip = request.headers.get('cf-connecting-ip') ?? ''
      const key = await signToken({ purpose: 'public-form-rate', formId: publication.link.formId, ip }, d.signingKey)
      await d.rate(key, publicFormPostsPerMinute, 60_000)
      const input = submission.parse(await readJsonBody(request, 64 * 1024))
      const { ctx, form, guard, link } = await current(publication)
      const commandId = await stableId({ purpose: 'public-form-response', generation: link.nonce, responseId: input.responseId })
      const command = {
        commandId, input: { appId: form.appId, entityId: form.entityId, formId: form.id, values: input.values },
        expected: [
          { ref: { appId: form.appId, entityId: RECORD_FORM_ENTITY_ID, recordId: form.id }, version: form.version },
          { ref: { appId: form.appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: form.entityId }, version: form.schema.version },
        ],
      }
      const hash = await canonicalHash({ action: 'form.submit', input: command.input, expected: command.expected, controlEpoch: null })
      try {
        // An exact retry can acknowledge a committed response. It exposes no record projection.
        if (await d.admission.replay(ctx, commandId, 'form.submit', form.appId, hash)) {
          await assertGuards(d.db, [guard])
          return
        }
        await confirmChallenge(input.challenge)
        const plan = await d.prepare(ctx, command, guard)
        await d.admission.commit(ctx, { ...plan, committedResult: { received: true } })
      } catch (error) {
        if (!(await d.db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first())) return unavailable()
        throw error
      }
    },
  }
}
