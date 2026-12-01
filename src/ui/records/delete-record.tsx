import { useEffect, useState } from 'react'
import type { Ref } from '../../contracts/primitives'
import type { EntitySchema, RecordRow } from '../../domains/records/contracts'
import type { TrashRecordResult } from '../../domains/records/trash/history'
import { useCommand, useResource } from '../shared/api'
import { CommandFeedback, ResourceState } from '../shared/presentation'
import { LinkedRecord } from './linked-record'
import { recordLabel } from './record-label'
import { useRecordHistoryWriter } from './grid-history'
type DeletionImpact = { ref: Ref; references: { ref: Ref; version: number; fieldId: string; effect: 'restrict' | 'unlink' | 'cascade' }[] }
export function TrashConfirmation({ schema }: { schema: EntitySchema }) {
  return <section className="cr-card cr-trash-confirmation" role="status"><h2>Record moved to Trash</h2><p>Use the history controls to restore the record. People with the right to delete it can also restore it from Settings → Trash within 30 days.</p><a className="cr-button" href={`/app/records/${schema.appId}/${schema.id}`}>Back to records</a></section>
}
export function DeleteRecord({ schema, record, onClose, onDeleted }: { schema: EntitySchema; record: RecordRow; onClose: () => void; onDeleted: (version: number) => void }) {
  const review = useResource<DeletionImpact>(`/api/v1/apps/${schema.appId}/entities/${schema.id}/records/${record.id}/delete-impact`)
  const command = useCommand<TrashRecordResult | Pick<TrashRecordResult, 'deleted' | 'trashUntil'>>(`delete-record:${record.id}`)
  const history = useRecordHistoryWriter(command.result.state)
  const [confirmed, setConfirmed] = useState(false)
  useEffect(() => {
    if (command.result.state !== 'committed') return
    const result = command.result.value
    if ('revisions' in result) {
      history?.accept(result)
      onDeleted(result.revisions[0]!.version)
    } else onDeleted(record.version + 1)
  }, [command.result.state])
  return <section className="cr-card cr-trash-confirmation"><h2>Delete {recordLabel(record, schema)}?</h2><p>This moves the record to Trash for 30 days. People with the right to delete it can restore it from Settings → Trash. Review affected relationships before continuing.</p><ResourceState resource={review.resource} operation="deletion impact" retry={() => { setConfirmed(false); review.refresh() }}>{impact => <>{impact.references.length ? <ul>{impact.references.map((reference, index) => <li key={index}><LinkedRecord reference={reference.ref} /> — {reference.effect === 'restrict' ? 'blocks deletion' : reference.effect === 'cascade' ? 'also moved to Trash' : 'relationship removed'}</li>)}</ul> : <p>No affected relationships were found.</p>}<label className="cr-choice"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /><span>I understand this record and any listed dependent records will be moved to Trash.</span></label><div className="cr-actions"><button className="cr-button" disabled={!!history?.busy || !confirmed || impact.references.some(reference => reference.effect === 'restrict') || !['idle', 'failed'].includes(command.result.state)} onClick={() => void command.submit('/api/v1/commands/record.delete', { ref: record.ref, confirmation: record.id }, [{ ref: record.ref, version: record.version }])}>Move to Trash</button><button className="cr-button cr-button--quiet" disabled={['submitting', 'pending', 'unknown'].includes(command.result.state)} onClick={onClose}>Keep record</button></div></>}</ResourceState><CommandFeedback {...command} /></section>
}
