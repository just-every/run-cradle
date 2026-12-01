import { useId, useState } from 'react'
import type { ReportCadence, ReportDelivery, SavedViewReports } from '../../domains/channels/report-contracts'
import type { View } from '../../domains/records/contracts'
import type { BaseAccess } from '../../domains/records/manual/base-role'
import { readApi, useResource } from '../shared/api'
import { ResourceState } from '../shared/presentation'

const frequencies: Record<ReportCadence, string> = {
  daily: 'Daily',
  weekly: 'Weekly on Monday',
  monthly: 'Monthly on the first',
}
const deliveryStatus: Record<ReportDelivery['state'], string> = {
  dispatching: 'Preparing or sending',
  accepted: 'Accepted by mail provider',
  failed: 'Failed',
  unknown: 'Provider acceptance unknown',
}

export function SavedViewReportSettings({ view }: { view: View }) {
  const access = useResource<BaseAccess>(`/api/v1/records/bases/${view.appId}/access`)
  const [open, setOpen] = useState(false)
  const panelId = useId()
  if (access.resource.state !== 'ready' || !access.resource.data.canManage) return null
  return <div className="cr-stack">
    <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" aria-expanded={open} aria-controls={panelId}
        onClick={() => setOpen(value => !value)}>Scheduled reports</button>
    </div>
    {open && <div id={panelId}><ReportPanel view={view} /></div>}
  </div>
}

function ReportPanel({ view }: { view: View }) {
  const url = `/api/v1/views/${view.id}/reports`
  const recipientSelect = useId()
  const frequencySelect = useId()
  const reports = useResource<SavedViewReports>(url, { refreshMs: 15000 })
  const [recipientId, setRecipientId] = useState('')
  const [cadence, setCadence] = useState<ReportCadence>('weekly')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function change(body: object, success: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await readApi(url, { method: 'POST', body: JSON.stringify(body) })
      setRecipientId('')
      setNotice(success)
      reports.refresh()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not update the report schedule.')
    } finally {
      setBusy(false)
    }
  }
  return <section className="cr-card cr-stack">
    <h2>Scheduled reports</h2>
    <ResourceState resource={reports.resource} operation="report schedules" retry={reports.refresh}>{data => {
      const active = new Set(data.items.filter(item => item.state === 'active').map(item => item.recipientId))
      const choices = data.recipients.filter(item => !active.has(item.id))
      const recipients = new Map(data.recipients.map(item => [item.id, item]))
      return <>
        <p>Reports run at 9:00 a.m. in {data.timezone}. Each email includes a summary and CSV based on the recipient’s current access.</p>
        {view.visibility === 'private' && <p>Only you can receive a report from this private view.</p>}
        {!data.mailReady ? <p>Configure SendGrid or Resend as the installation mail provider to send CSV attachments.</p> :
            <form className="cr-form" onSubmit={event => {
              event.preventDefault()
              if (choices.some(item => item.id === recipientId)) void change({ operation: 'schedule', recipientId, cadence }, 'Report scheduled.')
            }}>
              <div className="cr-field">
                <label htmlFor={recipientSelect}>Recipient</label>
                <select id={recipientSelect} value={recipientId} required disabled={busy} onChange={event => setRecipientId(event.target.value)}>
                  <option value="">Choose an operator</option>
                  {choices.map(item => <option key={item.id} value={item.id}>{item.name} ({item.email})</option>)}
                </select>
              </div>
              <div className="cr-field">
                <label htmlFor={frequencySelect}>Frequency</label>
                <select id={frequencySelect} value={cadence} disabled={busy} onChange={event => setCadence(event.target.value as ReportCadence)}>
                  {Object.entries(frequencies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <div className="cr-actions"><button className="cr-button" disabled={busy || !choices.some(item => item.id === recipientId)}>Schedule email</button></div>
            </form>}
        {data.items.length > 0 && <ul className="cr-stack">{data.items.map(item => {
          const name = recipients.get(item.recipientId)?.name ?? 'Operator without current base access'
          return <li key={item.id}>
            <strong>{name}</strong> · {frequencies[item.cadence]}{item.state === 'paused' ? ' · Paused' : item.state === 'stopped' ? ' · Stopped' : ''}
            {item.latest ? <p>{item.latest.slotLabel} · {deliveryStatus[item.latest.state]}{item.latest.error && <>. {item.latest.error}</>}</p> : <p>No report sent yet.</p>}
            {item.state !== 'stopped' && <button type="button" className="cr-button cr-button--quiet" disabled={busy}
              aria-label={`Stop report for ${name}`} onClick={() => void change({ operation: 'stop', reportId: item.id }, 'Report stopped.')}>Stop schedule</button>}
          </li>
        })}</ul>}
      </>
    }}</ResourceState>
    {error && <p className="cr-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>
}
