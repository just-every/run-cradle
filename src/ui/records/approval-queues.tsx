import {useCallback, useEffect, useState} from 'react'
import type {ApprovalQueueSummary} from '../../domains/records/approval-queues/definition'
import type {QueueDetail, QueueRecords} from '../../domains/records/approval-queues/service.server'
import type {EntitySchema} from '../../domains/records/contracts'
import {useCommand, useResource} from '../shared/api'
import {CommandFeedback, Empty, ResourceState} from '../shared/presentation'
import {ApprovalQueueEditor} from './approval-queue-editor'
import {CellDisplay} from './record-fields'
import './approval-queues.css'

export function ApprovalQueues({schema}: {schema: EntitySchema}) {
  const path = `/api/v1/apps/${schema.appId}/entities/${schema.id}/approval-queues`
  const {resource, refresh} = useResource<{canConfigure: boolean; items: ApprovalQueueSummary[]}>(path)
  const [selection, setSelection] = useState('')
  const [editing, setEditing] = useState<'new' | ApprovalQueueSummary | null>(null)
  const onSaved = useCallback((id: string) => { setEditing(null); setSelection(id); refresh() }, [refresh])
  return <section className="cr-card cr-approvals" aria-label="Approval queues">
    <ResourceState resource={resource} retry={refresh} operation="approval queues">{data => {
      const selected = data.items.find(item => item.id === selection) ?? data.items[0]
      if (data.canConfigure && editing)
        return <ApprovalQueueEditor schema={schema} queue={editing === 'new' ? undefined : editing} onSaved={onSaved} onClose={() => setEditing(null)} />
      return <>
        <header className="cr-approval-header">
          <h2>Approval queues</h2>
          <div className="cr-actions">
            {selected?.configuration && <button type="button" className="cr-button cr-button--quiet" onClick={() => setEditing(selected)}>Edit queue</button>}
            {data.canConfigure && <button type="button" className="cr-button" onClick={() => setEditing('new')}>New approval queue</button>}
          </div>
        </header>
        {selected ? <>
          <label className="cr-field">Queue<select value={selected.id} onChange={event => setSelection(event.target.value)}>
            {data.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <QueueReview key={`${selected.id}:${selected.version}`} schema={schema} queueId={selected.id} path={`${path}/${selected.id}`} />
        </> : <Empty headingLevel={3} title="No approval queues">{data.canConfigure
          ? 'Create a queue for this table.' : 'A base owner or creator can set up a queue for this table.'}</Empty>}
      </>
    }}</ResourceState>
  </section>
}

function QueueReview({schema, queueId, path}: {schema: EntitySchema; queueId: string; path: string}) {
  const [cursor, setCursor] = useState<string | null>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const [completed, setCompleted] = useState<string | null>(null)
  const {resource, refresh} = useResource<QueueRecords>(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path)
  const onApplied = useCallback((recordId: string) => {
    setCompleted(recordId)
    setSelection(null)
    if (cursor) setCursor(null)
    else refresh()
  }, [cursor, refresh])
  const reloadQueue = useCallback(() => {
    if (cursor) setCursor(null)
    else refresh()
  }, [cursor, refresh])
  return <>
    {completed && <p role="status">Action applied.</p>}
    <ResourceState resource={resource} operation="queued records" retry={() => cursor ? setCursor(null) : refresh()}>{page => {
      const target = page.items.find(row => row.id === selection) ?? page.items.find(row => row.id !== completed) ?? page.items[0]
      if (!target) return <Empty headingLevel={3} title="No requests in this queue">You're caught up.</Empty>
      const titleField = schema.fields.find(field => field.id === page.titleFieldId)
      return <div className="cr-approval-workspace">
        <aside aria-label="Requests in queue">
          <p className="cr-muted">{page.total.value}{page.total.kind === 'at_least' ? '+' : ''} in queue</p>
          <ul className="cr-approval-records">{page.items.map(row => <li key={row.id}>
            <button type="button" className="cr-button cr-button--quiet" aria-pressed={row.id === target.id} onClick={() => setSelection(row.id)}>
              {row.fields[page.titleFieldId] ? <CellDisplay cell={row.fields[page.titleFieldId]} field={titleField} appId={schema.appId} />
                : <span>Record {row.id.slice(-6)}</span>}
            </button>
          </li>)}</ul>
          <div className="cr-actions">
            {cursor && <button type="button" className="cr-button cr-button--quiet" onClick={() => setCursor(null)}>First page</button>}
            {page.nextCursor && <button type="button" className="cr-button cr-button--quiet" onClick={() => setCursor(page.nextCursor)}>Next page</button>}
          </div>
        </aside>
        <QueueRecord key={target.id} schema={schema} queueId={queueId} path={`${path}/records/${target.id}`}
          titleFieldId={page.titleFieldId} onApplied={onApplied} onReloadQueue={reloadQueue} />
      </div>
    }}</ResourceState>
  </>
}

function QueueRecord({schema, queueId, path, titleFieldId, onApplied, onReloadQueue}: {
  schema: EntitySchema; queueId: string; path: string; titleFieldId: string; onApplied(id: string): void; onReloadQueue(): void
}) {
  const {resource, refresh} = useResource<QueueDetail>(path)
  const command = useCommand<{ref: {recordId: string}}>(`approval-queue:${path}`)
  const result = command.result
  useEffect(() => { if (result.state === 'committed') onApplied(result.value.ref.recordId) }, [result, onApplied])
  const busy = !['idle', 'failed', 'cancelled'].includes(result.state)
  const title = schema.fields.find(field => field.id === titleFieldId)
  return <section className="cr-approval-detail" aria-label="Request details">
    <ResourceState resource={resource} operation="request details" retry={resource.state === 'not_found' ? onReloadQueue : refresh}>{({record, actions, version}) => <>
      <h3>{record.fields[titleFieldId] ? <CellDisplay cell={record.fields[titleFieldId]} field={title} appId={schema.appId} /> : 'Record details'}</h3>
      <dl className="cr-approval-fields">{schema.fields.filter(field => field.id !== titleFieldId && field.id in record.fields).map(field =>
        <div key={field.id}><dt>{field.label}</dt><dd><CellDisplay cell={record.fields[field.id]} field={field} appId={schema.appId} record={{...record.ref, fieldId: field.id}} /></dd></div>)}</dl>
      <div className="cr-actions" aria-label="Approval actions">
        {actions.map(action => <button type="button" key={action.id} disabled={busy || !action.enabled} className="cr-button"
          onClick={() => void command.submit('/api/v1/commands/approval-queue.run',
            {ref: record.ref, queueId, queueVersion: version, actionId: action.id}, [{ref: record.ref, version: record.version}])}>
          {action.label}
        </button>)}
      </div>
      {actions.some(action => !action.enabled) && <p className="cr-muted">Unavailable actions require access to update the configured fields and add a comment.</p>}
    </>}</ResourceState>
    <CommandFeedback {...command} />
    {result.state === 'failed' && ['version_conflict', 'schema_conflict', 'not_found'].includes(result.error.detail.code) &&
      <button type="button" className="cr-button cr-button--quiet" onClick={() => { command.reset(); onReloadQueue() }}>Reload queue</button>}
  </section>
}
