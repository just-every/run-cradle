import { createFileRoute } from '@tanstack/react-router'
import { PublicLayout } from '../core/app/ui/public-layout'
import { loadPublicForm } from '../core/app/public-form-loader'
import { PublicFormResponse } from '../ui/records/public-form'

export const Route = createFileRoute('/forms/$token')({
  loader: ({ params }) => loadPublicForm({ data: params.token }),
  head: ({ loaderData }) => ({ meta: [{ title: loaderData && 'form' in loaderData ? loaderData.form.title : 'Form unavailable' }] }),
  headers: ({ loaderData }) => loaderData && 'rateLimited' in loaderData ? { 'retry-after': '60' } : undefined,
  component: Page,
})

function Page() {
  const { config } = Route.useRouteContext()
  const { token } = Route.useParams()
  const result = Route.useLoaderData()
  return <PublicLayout config={config} ribbon="short">{'form' in result
    ? <PublicFormResponse key={token} form={result.form} token={token} />
    : <section className="cr-card"><h1>Too many requests</h1><p>Try opening the form again in a minute.</p></section>}
  </PublicLayout>
}
