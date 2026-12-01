import { createFileRoute } from '@tanstack/react-router'
import { DocumentDataContext } from '../core/app/document-data'
import { loadVersionedDocumentData } from '../core/app/versioned-loaders'
import { editorLeaf } from '../core/features/editor/leaf'
import { InterfacePage } from '../ui/records/interfaces/pages'

export const Route = createFileRoute('/app/records/$appId/interfaces/$pageId')({
  loader: ({ params }) => loadVersionedDocumentData({ data: [`/api/v1/apps/${params.appId}/interfaces/${params.pageId}`] }),
  component: editorLeaf(Page),
})

function Page() {
  const { appId, pageId } = Route.useParams()
  return <DocumentDataContext key={appId + pageId} value={Route.useLoaderData()}><InterfacePage appId={appId} pageId={pageId} /></DocumentDataContext>
}
