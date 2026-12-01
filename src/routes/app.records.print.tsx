import { createFileRoute } from '@tanstack/react-router'
import { idSchema } from '../domains/records/validators'
import { PrintPreviewPage } from '../ui/records/print/print-preview-page'
import type { PrintDestination, PrintSource } from '../ui/records/print/print-actions'

export const Route = createFileRoute('/app/records/print')({
  validateSearch: (search): { source: PrintSource | null; destination: PrintDestination } => {
    const destination = search.destination === 'pdf' ? 'pdf' : 'printer'
    const app = idSchema.safeParse(search.appId)
    const entity = idSchema.safeParse(search.entityId)
    const record = idSchema.safeParse(search.recordId)
    const view = idSchema.safeParse(search.viewId)
    const source = search.kind === 'view' && view.success
      ? { kind: 'view' as const, viewId: view.data }
      : search.kind === 'record' && app.success && entity.success && record.success
        ? { kind: 'record' as const, appId: app.data, entityId: entity.data, recordId: record.data }
        : null
    return { source, destination }
  },
  head: () => ({ meta: [{ title: 'Print preview · Cradle' }] }),
  component: Page,
})

function Page() {
  const { source, destination } = Route.useSearch()
  return <PrintPreviewPage key={JSON.stringify(source)} source={source} destination={destination} />
}
