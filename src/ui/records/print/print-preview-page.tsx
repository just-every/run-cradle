import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { EntitySchema, RecordDetail } from '../../../domains/records/contracts'
import { readApi } from '../../shared/api'
import type { PrintDestination, PrintSource } from './print-actions'
import { RecordPrintContent, ViewPrintContent } from './print-content'
import { readPrintView, type PrintView } from './read-print-view'
import './print.css'

type Snapshot = { kind: 'record'; schema: EntitySchema; detail: RecordDetail } | { kind: 'view'; view: PrintView }

async function readPreview(source: PrintSource, signal: AbortSignal): Promise<Snapshot> {
  if (source.kind === 'view') return { kind: 'view', view: await readPrintView(source.viewId, signal) }
  const base = `/api/v1/apps/${encodeURIComponent(source.appId)}/entities/${encodeURIComponent(source.entityId)}`
  const [{ data: schema }, { data: detail }] = await Promise.all([
    readApi<EntitySchema>(base, { cache: 'no-store' }, signal),
    readApi<RecordDetail>(`${base}/records/${encodeURIComponent(source.recordId)}`, { cache: 'no-store' }, signal),
  ])
  return { kind: 'record', schema, detail }
}

export function PrintPreviewPage({ source, destination }: { source: PrintSource | null; destination: PrintDestination }) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ snapshot?: Snapshot; error?: string }>({})
  const retry = () => { setState({}); setAttempt(value => value + 1) }

  useEffect(() => {
    if (!source) return
    const request = new AbortController()
    const revoke = () => {
      request.abort()
      setState({ error: 'Your session ended. Sign in again to print.' })
    }
    document.addEventListener('cradle:session-revoked', revoke)
    void readPreview(source, request.signal).then(snapshot => {
      if (!request.signal.aborted) setState({ snapshot })
    }, error => {
      if (!request.signal.aborted) setState({ error: error instanceof Error ? error.message : 'Could not read this print preview.' })
    })
    return () => {
      request.abort()
      document.removeEventListener('cradle:session-revoked', revoke)
    }
  }, [source, attempt])

  return <main className="cr-print-page">
    {!source ? <p role="alert">This print link is invalid.</p> : state.snapshot
      ? <PrintDocument destination={destination}>{state.snapshot.kind === 'record'
        ? <RecordPrintContent schema={state.snapshot.schema} detail={state.snapshot.detail} />
        : <ViewPrintContent snapshot={state.snapshot.view} />}</PrintDocument>
      : state.error ? <div className="cr-print-controls cr-stack">
        <p role="alert">{state.error}</p>
        <button className="cr-button" type="button" onClick={retry}>Read preview again</button>
      </div> : <p role="status">Preparing print preview…</p>}
  </main>
}

function PrintDocument({ destination, children }: { destination: PrintDestination; children: ReactNode }) {
  const [paper, setPaper] = useState<'letter' | 'a4'>('letter')
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait')
  const [ready, setReady] = useState(false)
  const sheet = useRef<HTMLElement>(null)

  useEffect(() => {
    const element = sheet.current!
    function check() {
      setReady(!element.querySelector('[aria-busy="true"]') &&
        Array.from(element.querySelectorAll('img')).every(image => image.complete))
    }
    const observer = new MutationObserver(check)
    observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'src'] })
    element.addEventListener('load', check, true)
    element.addEventListener('error', check, true)
    check()
    return () => {
      observer.disconnect()
      element.removeEventListener('load', check, true)
      element.removeEventListener('error', check, true)
    }
  }, [])

  return <>
    <div className="cr-print-controls cr-stack">
      <div className="cr-actions">
        <label className="cr-field">Paper size
          <select value={paper} onChange={event => setPaper(event.target.value === 'a4' ? 'a4' : 'letter')}>
            <option value="letter">US Letter</option><option value="a4">A4</option>
          </select>
        </label>
        <label className="cr-field">Orientation
          <select value={orientation} onChange={event => setOrientation(event.target.value === 'landscape' ? 'landscape' : 'portrait')}>
            <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
          </select>
        </label>
        <button className="cr-button" type="button" disabled={!ready} onClick={() => window.print()}>
          {destination === 'pdf' ? 'Open print dialog' : 'Print'}
        </button>
      </div>
      {destination === 'pdf' && <p>Choose “Save as PDF” as the destination in the print dialog.</p>}
      {!ready && <p role="status">Loading linked records and attachments…</p>}
    </div>
    <article className="cr-print-sheet" data-paper={paper} data-orientation={orientation} ref={sheet}>
      {children}
    </article>
  </>
}
