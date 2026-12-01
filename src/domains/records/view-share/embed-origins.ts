import { z } from 'zod'
import { maxEmbedOrigins } from './contracts'

const originOnly = /^https?:\/\/[^/?#\\\s@]+\/?$/i
const cspOrigin = /^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?$/
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

function normalizeOrigin(input: string) {
  if (!originOnly.test(input)) return null
  const url = URL.parse(input)
  if (!url || !cspOrigin.test(url.origin)) return null
  if (url.protocol === 'http:' && !loopback.has(url.hostname)) return null
  return url.origin
}

export const embedOriginsSchema = z.array(z.string().trim().max(255).transform((input, ctx) => {
  const origin = normalizeOrigin(input)
  if (origin !== null) return origin
  ctx.addIssue({ code: 'custom', message: 'Enter an HTTPS origin without a path, query, fragment or wildcard. Local loopback sites may use HTTP.' })
  return z.NEVER
})).max(maxEmbedOrigins).transform(origins => [...new Set(origins)]).default([])
