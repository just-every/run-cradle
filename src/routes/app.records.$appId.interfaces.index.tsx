import { createFileRoute } from '@tanstack/react-router'
import { DocumentDataContext } from '../core/app/document-data'
import { loadVersionedDocumentData } from '../core/app/versioned-loaders'
import { editorLeaf } from '../core/features/editor/leaf'
import { InterfaceIndex } from '../ui/records/interfaces/pages'

export const Route = createFileRoute('/app/records/$appId/interfaces/')({
  loader: ({ params }) => loadVersionedDocumentData({ data: [`/api/v1/apps/${params.appId}/interfaces`] }),
  component: editorLeaf(Page),
})

function Page() {
  const { appId } = Route.useParams()
  return <DocumentDataContext key={appId} value={Route.useLoaderData()}><InterfaceIndex appId={appId} /></DocumentDataContext>
}
