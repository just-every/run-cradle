import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import type { PublicForm } from '../../domains/records/public-forms/contracts'

type LoadResult = { form: PublicForm } | { rateLimited: true }

export const loadPublicForm = createServerFn({ method: 'GET' }).validator((value: unknown) => {
  if (typeof value !== 'string' || value.length > 215) throw notFound()
  return value
}).handler(async ({ data }): Promise<LoadResult> => {
  const [{ env }, { getRequest, setResponseHeader, setResponseStatus }, { currentComposition }] = await Promise.all([
    import('cloudflare:workers'), import('@tanstack/react-start/server'), import('./application-cache.server'),
  ])
  setResponseHeader('cache-control', 'private, no-store')
  setResponseHeader('referrer-policy', 'no-referrer')
  const { runtime } = await currentComposition(env)
  try {
    return { form: await runtime.records.publicForms.read(data, getRequest()) }
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'not_found') throw notFound()
      if (error.code === 'rate_limited') {
        setResponseStatus(429)
        setResponseHeader('retry-after', '60')
        return { rateLimited: true }
      }
    }
    throw new Error('The form could not be loaded.')
  }
})
