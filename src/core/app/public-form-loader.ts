import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'

export const loadPublicForm = createServerFn({ method: 'GET' }).validator((value: unknown) => {
  if (typeof value !== 'string' || value.length > 215) throw notFound()
  return value
}).handler(async ({ data }) => {
  const [{ env }, { setResponseHeader }, { currentComposition }] = await Promise.all([
    import('cloudflare:workers'), import('@tanstack/react-start/server'), import('./application-cache.server'),
  ])
  setResponseHeader('cache-control', 'private, no-store')
  setResponseHeader('referrer-policy', 'no-referrer')
  const { runtime } = await currentComposition(env)
  try {
    return await runtime.records.publicForms.read(data)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'not_found') throw notFound()
    throw new Error('The form could not be loaded.')
  }
})
