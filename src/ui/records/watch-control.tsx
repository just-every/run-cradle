import { useDocumentSession } from '../../core/app/document-context'
import { useRef, useState } from 'react'
import { readApi, useResource } from '../shared/api'
import type { WatchFrequency, WatchSettings, WatchTarget } from '../../domains/records/watch-contracts'
import { ViewSheet } from './view-sheet'

export function WatchControl({ appId, entityId, target }: { appId: string; entityId: string; target?: WatchTarget }) {
  const session = useDocumentSession()
  const kind = target?.kind ?? 'table'
  const url = `/api/v1/apps/${appId}/entities/${entityId}/watch${target ? `/${kind}/${target.id}` : ''}`
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (session?.guest) return null
  return <><button ref={trigger} type="button" aria-haspopup="dialog" className="cr-button cr-button--quiet" onClick={() => setOpen(true)}>Watch {kind}</button>
    {open && <WatchSettingsSheet key={url} url={url} kind={kind} anchor={trigger} close={() => setOpen(false)} />}
  </>
}

function WatchSettingsSheet({ url, kind, anchor, close }: {
  url: string; kind: WatchTarget['kind']; anchor: React.RefObject<HTMLButtonElement | null>; close(): void
}) {
  const { resource, refresh } = useResource<WatchSettings>(url)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(frequency: WatchFrequency | null) {
    setError(null)
    setPending(true)
    try {
      await readApi<WatchSettings>(url, { method: 'POST', body: JSON.stringify({ frequency }) })
      refresh()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save the watch.')
    } finally {
      setPending(false)
    }
  }
  return <ViewSheet open anchor={anchor} title={`Watch ${kind}`} onClose={close}>
    {resource.state === 'loading' ? <p role="status">Loading watch settings…</p> : resource.state !== 'ready'
      ? <p role="alert">{resource.error.message}</p> : <>
        <label className="cr-field">Delivery
          <select value={resource.data.frequency ?? ''} disabled={pending} onChange={event => void save((event.target.value || null) as WatchFrequency | null)}>
            <option value="">Off</option>
            <option value="immediate">Immediately</option>
            <option value="daily">Daily digest</option>
          </select>
        </label>
        <p>Get updates in your inbox and by email. The daily digest runs at 9 a.m. workspace time.</p>
      </>}
    {error && <p role="alert">{error}</p>}
  </ViewSheet>
}
