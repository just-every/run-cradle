import { fontHead } from '../../base/font-head'
import { themeFrame } from '../../base/theme-frame'
import type { CompanyProfile } from '../platform/company-first-run.server'

const escape = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)

export async function companyHome(request: Request, name: string, profile: CompanyProfile): Promise<Response> {
  const { about, website, email, phone, address } = profile
  const frame = await themeFrame({ href: '/rer-theme.css' })
  const mailbox = email && encodeURIComponent(email).replace('%40', '@')
  const dial = phone?.replace(/[ ().-]/g, '')
  const contact = [
    website && `<a href="${escape(website)}">Visit website</a>`,
    email && `<a href="mailto:${mailbox}">Email ${escape(email)}</a>`,
    phone && (dial && /^\+?\d{3,20}$/.test(dial)
      ? `<a href="tel:${dial}">Call ${escape(phone)}</a>` : escape(phone)),
    address && escape(address),
  ].filter(Boolean)
  const title = escape(name)
  const body = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${fontHead}${frame.head}</head><body><main><h1>${title}</h1>${about ? `<p>${escape(about)}</p>` : ''}${contact.length ? `<ul>${contact.map(item => `<li>${item}</li>`).join('')}</ul>` : ''}<a href="/signin">Staff sign in</a></main></body></html>`
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; ${frame.policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'content-type': 'text/html; charset=utf-8',
      'referrer-policy': 'no-referrer',
      'vary': 'Cookie',
      'x-content-type-options': 'nosniff',
      'x-rer-document': 'lobby',
    },
  })
}
