import { createFileRoute, notFound } from '@tanstack/react-router'
import { loadSharedView } from '../core/app/shared-view-loader'
import { sharedViewPath, sharedViewToken } from '../domains/records/view-share/contracts'
import { SharedViewPassword, SharedViewTable } from '../ui/records/shared-view-page'

export const Route = createFileRoute('/shared/views/$token')({
  validateSearch: (search: Record<string, unknown>) => ({
    cursor: typeof search.cursor === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(search.cursor) && search.cursor.length <= 1000 ? search.cursor : undefined,
  }),
  loaderDeps: ({ search }) => ({ cursor: search.cursor }),
  loader: ({ params, deps }) => {
    if (!sharedViewToken.test(params.token)) throw notFound()
    return loadSharedView({ data: { token: params.token, cursor: deps.cursor } })
  },
  head: () => ({ meta: [{ title: 'Shared view · Cradle' }, { name: 'robots', content: 'noindex, nofollow' }] }),
  component: Page,
})

function Page() {
  const { token } = Route.useParams(), { cursor } = Route.useSearch(), data = Route.useLoaderData()
  const path = sharedViewPath(token)
  return <main className="cr-shared-view cr-stack">
    {data.state === 'password' && <SharedViewPassword path={path} />}
    {data.state === 'unavailable' && <h1>This shared view is unavailable</h1>}
    {data.state === 'stale' && <><h1>The shared view has changed</h1><a className="cr-link" href={path}>Return to the first page</a></>}
    {data.state === 'ready' && <SharedViewTable path={path} page={data.page} firstPage={!cursor} />}
  </main>
}
