import { createFileRoute } from '@tanstack/react-router'
import { PublicLayout } from '../core/app/ui/public-layout'
import { loadPublicForm } from '../core/app/public-form-loader'
import { PublicFormResponse } from '../ui/records/public-form'

export const Route = createFileRoute('/forms/$token')({
  loader: ({ params }) => loadPublicForm({ data: params.token }),
  head: ({ loaderData }) => ({ meta: [{ title: loaderData?.title ?? 'Form unavailable' }] }),
  component: Page,
})

function Page() {
  const { config } = Route.useRouteContext()
  const { token } = Route.useParams()
  return <PublicLayout config={config} ribbon="short"><PublicFormResponse key={token} form={Route.useLoaderData()} token={token} /></PublicLayout>
}
