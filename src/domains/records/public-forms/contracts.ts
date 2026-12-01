import type { Field, Form } from '../contracts'

export const publicFormPath = '/forms'
export const publicFormApi = '/api/v1/public-forms'
export const publicFormAttemptsPerFormPerMinute = 5
export const publicFormAttemptsPerIpPerMinute = 30
export const publicFormReadsPerIpPerMinute = 30
export const publicFormBodyBytes = 64 * 1024
export const turnstileAction = 'public_record_form'
export const turnstileOrigin = 'https://challenges.cloudflare.com'

export type PublicForm = Pick<Form, 'title' | 'fields'> & {
  siteKey: string
  inputs: Field[]
}
export type PublicFormLink = { url: string | null; publishProblem: string | null }
export type PublicFormLinkAction = 'publish' | 'close' | 'rotate'
