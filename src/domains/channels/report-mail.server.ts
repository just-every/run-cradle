import type { PlatformBindings } from '../../core/platform/bindings'
import { hostedMailConfig, hostedMailConfigured } from '../../core/platform/hosted-mail.server'
import { createMailSender, MailValidationError } from '../../../vendor/base/modules/mail/index.mjs'
import { AdmissionError } from '../admission/errors'
import type { SqlPredicate } from '../admission/ports'
import { assertGuards } from '../records/fence.server'

export const reportMailConfigured = (env: PlatformBindings) =>
  (env.MAIL_PROVIDER === 'sendgrid' || env.MAIL_PROVIDER === 'resend') && hostedMailConfigured(env)

export async function sendReportMail(env: PlatformBindings, message: Parameters<ReturnType<typeof createMailSender>['send']>[0],
  guards: SqlPredicate[]) {
  const sender = createMailSender(hostedMailConfig(env)!)
  await assertGuards(env.DB, guards)
  try {
    const result = await sender.send(message)
    if (result.status === 'accepted') return { state: 'accepted', receiptId: result.providerMessageId ?? null, error: null }
    if (result.status === 'uncertain') return { state: 'unknown', receiptId: null, error: 'Provider acceptance is unknown. This report will not be sent again for this slot.' }
    return { state: 'failed', receiptId: null, error: 'The provider did not accept the report.' }
  } catch (error) {
    if (error instanceof MailValidationError) throw new AdmissionError('validation', 'The installation mail provider rejected this message before dispatch.')
    return { state: 'unknown', receiptId: null, error: 'Provider acceptance is unknown. This report will not be sent again for this slot.' }
  }
}
