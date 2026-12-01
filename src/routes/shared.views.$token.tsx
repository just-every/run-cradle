import { createFileRoute, notFound } from '@tanstack/react-router'
import { loadSharedView } from '../core/app/shared-view-loader'
import { sharedViewCursorFormat, sharedViewCursorMaxLength, sharedViewPath, sharedViewToken } from '../domains/records/view-share/contracts'
import { ProtectedSharedView } from '../ui/records/protected-shared-view'
import { SharedViewTable } from '../ui/records/shared-view-page'

export const Route = createFileRoute('/shared/views/$token')({
  validateSearch: (search: Record<string, unknown>) => ({
    cursor: typeof search.cursor === 'string' && search.cursor.length <= sharedViewCursorMaxLength && sharedViewCursorFormat.test(search.cursor) ? search.cursor : undefined,
  }),
  loaderDeps: ({ search }) => ({ cursor: search.cursor }),
  loader: ({ params, deps }) => {
    if (!sharedViewToken.test(params.token)) throw notFound()
    return loadSharedView(params.token, deps.cursor)
  },
  head: () => ({ meta: [{ title: 'Shared view · Cradle' }, { name: 'robots', content: 'noindex, nofollow' }] }),
  component: Page,
})

function Page() {
  const { token } = Route.useParams(), { cursor } = Route.useSearch(), data = Route.useLoaderData()
  const path = sharedViewPath(token)
  return <main className="cr-shared-view cr-stack">
    {data.state === 'password' && <ProtectedSharedView key={path} path={path} />}
    {data.state === 'unavailable' && <h1>This shared view is unavailable</h1>}
    {data.state === 'stale' && <><h1>The shared view has changed</h1><a className="cr-link" href={path}>Return to the first page</a></>}
    {data.state === 'rate_limited' && <h1>Too many requests. Try again later.</h1>}
    {data.state === 'ready' && <SharedViewTable path={path} page={data.page} firstPage={!cursor} />}
  </main>
}
