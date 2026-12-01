import { FormEditor } from './form-editor'
import { useState } from 'react'
import type { Page } from '../../contracts/primitives'
import { type EntitySchema, type Form } from '../../domains/records/contracts'
import { useResource } from '../shared/api'
import { Empty, ResourceState } from '../shared/presentation'
export function FormsPanel({ schema, mayAuthor }: { schema: EntitySchema; mayAuthor: boolean }) {
  const forms = useResource<Page<Form>>(`/api/v1/apps/${schema.appId}/forms`)
  const [editing, setEditing] = useState<Form | 'new' | null>(null)
  if (mayAuthor && editing) return <section className="cr-stack">
    <FormEditor schema={schema} initial={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); forms.refresh() }} />
  </section>
  return <section className="cr-stack">
    {mayAuthor && <button className="cr-button cr-button--quiet" onClick={() => setEditing('new')}>Create form</button>}
    <ResourceState resource={forms.resource} operation="record forms" retry={forms.refresh}>{page => {
      const tableForms = page.items.filter(form => form.entityId === schema.id)
      return tableForms.length ? tableForms.map(form => <article className="cr-card" key={form.id}>
        <h3>{form.title}</h3>
        <div className="cr-actions">
          <a className="cr-button cr-button--quiet" href={`/app/forms/${form.id}`}>Open form</a>
          {mayAuthor && <button className="cr-button cr-button--quiet" onClick={() => setEditing(form)}>Edit form</button>}
        </div>
      </article>) : <Empty headingLevel={2} title="No forms for these records">{mayAuthor ? 'Create a focused form using the writable fields.' : 'Forms will appear here when they are available.'}</Empty>
    }}</ResourceState>
  </section>
}
