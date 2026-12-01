import {TemplateButtons} from './template-buttons'
import {RecordCalendarSync} from './calendar-sync'
import { GridHistoryProvider } from './grid-history'
import { BoardHistoryToolbar } from './board-history-toolbar'
import { IncomingRelations } from './base-import/incoming-relations'
import './records.css'
import { RecordComments } from '../evidence/record-comments'
import { RecordHistory } from '../evidence/record-history'
import { recordLabel } from './record-label'
import { useEffect, useState } from 'react'
import type { EntitySchema, RecordDetail, RecordRow } from '../../domains/records/contracts'
import { OperatorFeaturePage } from '../../core/app/screens/operator-feature-page'
import { useResource } from '../shared/api'
import { LiveRecordsStatus, useLiveRecords } from './live-records'
import { ResourceState, Timestamp } from '../shared/presentation'
import { CellDisplay } from './record-fields'
import { DeleteRecord, TrashConfirmation } from './delete-record'
import { RecordEditor } from './record-editor'
import { RecordCopyActions } from './record-copy-actions'
export function RecordDetailPage({ appId, entityId, recordId }: { appId: string; entityId: string; recordId: string }) {
  const base = `/api/v1/apps/${appId}/entities/${entityId}`
  const schema = useResource<EntitySchema>(base)
  const detail = useLiveRecords<RecordDetail>(`${base}/records/${recordId}`, undefined, `${base}/presence`, () => {})
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState<RecordRow | null>(null)
  const [trashedVersion, setTrashedVersion] = useState<number | null>(null)
  const currentVersion = detail.resource.state === 'ready' ? detail.resource.data.record.version : null
  const restored = trashedVersion !== null && currentVersion !== null && currentVersion > trashedVersion
  useEffect(() => { if (restored) setTrashedVersion(null) }, [restored])
  const [historyOpen, setHistoryOpen] = useState(false)
  const canEdit = (data: RecordDetail) => data.record.allowedActions.some(action => action.action === 'record.patch' && action.enabled)
  return <OperatorFeaturePage currentPath="/app/records" title=""><div className="cr-page cr-records-page"><a className="cr-record-back" href={`/app/records/${appId}/${entityId}`}>← Back to records</a><LiveRecordsStatus {...detail} /><ResourceState resource={schema.resource} operation="record schema" retry={schema.refresh}>{schemaData => <GridHistoryProvider key={`${schemaData.appId}:${schemaData.id}:${schemaData.version}`} schema={schemaData} onTrashed={({ ref, version }) => { if (ref.appId === appId && ref.entityId === entityId && ref.recordId === recordId) setTrashedVersion(version) }}><BoardHistoryToolbar label="Record editing" />{deleting ? <DeleteRecord schema={schemaData} record={deleting} onClose={() => setDeleting(null)} onDeleted={version => { setTrashedVersion(version); setDeleting(null); detail.refresh() }} /> : trashedVersion !== null && !restored ? <TrashConfirmation schema={schemaData} /> : <ResourceState resource={detail.resource} operation="record" retry={detail.refresh}>{data => { const relations = data.relations.filter(relation => relation.page.items.length > 0); const incoming = data.incomingRelations?.some(relation => relation.page.items.length > 0); return editing ? <section className="cr-card"><RecordEditor schema={schemaData} record={data.record} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); detail.refresh() }} /></section> : <><header className="cr-page-header"><div><p className="cr-eyebrow">{schemaData.label} · version {data.record.version}</p><h1>{recordLabel(data.record, schemaData)}</h1></div><button className="cr-button" onClick={() => setEditing(true)} disabled={!canEdit(data)}>Edit record</button></header><div className={`cr-record-layout${relations.length || incoming ? '' : ' cr-record-layout--single'}`}><dl className="cr-card cr-record-fields">{schemaData.fields.filter(field => !relations.some(relation => relation.fieldId === field.id)).map(field => <div key={field.id} className="cr-field"><dt>{field.label}</dt><dd><CellDisplay appId={schemaData.appId} field={field} cell={data.record.fields[field.id]} record={field.type==='attachment'?{appId:schemaData.appId,entityId:schemaData.id,recordId:data.record.id,fieldId:field.id}:undefined} /></dd></div>)}</dl>{(relations.length > 0 || incoming) && <div className="cr-record-side">{relations.map(relation => <section className="cr-card cr-section cr-record-relation" key={relation.fieldId}><h2>{schemaData.fields.find(field => field.id === relation.fieldId)?.label ?? 'Linked records'}</h2><CellDisplay appId={schemaData.appId} field={schemaData.fields.find(field => field.id === relation.fieldId)} cell={data.record.fields[relation.fieldId]} /></section>)}<IncomingRelations relations={data.incomingRelations} appId={schemaData.appId} /></div>}</div><details className="cr-detail"><summary>Record actions</summary><RecordCopyActions schema={schemaData} record={data.record} /><TemplateButtons schema={schemaData} record={data.record} /><button className="cr-button cr-button--quiet" disabled={!data.record.allowedActions.some(action => action.action === 'record.delete' && action.enabled)} onClick={() => setDeleting(data.record)}>Delete record</button></details><RecordCalendarSync schema={schemaData} records={[data.record]} recordId={recordId} onApplied={detail.refresh} /><RecordComments record={data.record} /><details className="cr-detail" onToggle={event => setHistoryOpen(event.currentTarget.open)}><summary>History and evidence</summary><p>Created <Timestamp value={data.record.createdAt} /> · Updated <Timestamp value={data.record.updatedAt} /></p>{historyOpen && <RecordHistory subject={data.record.ref} schema={schemaData} record={data.record} onRestored={detail.refresh} />}{data.evidenceIds.map((id, index) => <p key={id}><a className="cr-link" href={`/app/evidence/${id}`}>Supporting source {index + 1}</a></p>)}</details></> }}</ResourceState>}</GridHistoryProvider>}</ResourceState></div></OperatorFeaturePage>
}
