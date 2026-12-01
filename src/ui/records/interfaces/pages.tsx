import { useState } from 'react'
import { useHydrated } from '@tanstack/react-router'
import type { CommandResult } from '../../../contracts/primitives'
import { OperatorFeaturePage } from '../../../core/app/screens/operator-feature-page'
import { createUlid } from '../../../core/shared/ids'
import type { InterfaceHistory, InterfacePageData, InterfaceSummary } from '../../../domains/records/interfaces/definition'
import { readApi, useResource } from '../../shared/api'
import { ResourceState, Timestamp } from '../../shared/presentation'
import { InterfaceEditor, newDraft, type Draft } from './editor'
import { PublishedLayout } from './layout'
import './interfaces.css'

const listApi = (appId: string) => '/api/v1/apps/' + appId + '/interfaces'
const listPath = (appId: string) => '/app/records/' + appId + '/interfaces'
const button = 'cr-button cr-button--quiet'
type Publish = ({ kind: 'publish' } & Draft) | { kind: 'restore'; version: number }

function usePublish(api: string, expectedVersion: number) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function publish(input: Publish, onSuccess: (result: InterfaceSummary) => void) {
    setBusy(true)
    setError('')
    try {
      const { data } = await readApi<CommandResult<InterfaceSummary>>(api, {
        method: 'POST', body: JSON.stringify({ ...input, expectedVersion, commandId: createUlid() }),
      })
      if (data.state !== 'committed') throw new Error('The interface version could not be published.')
      onSuccess(data.value)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The interface version could not be published.')
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, publish, clear: () => setError('') }
}

export function InterfaceIndex({ appId }: { appId: string }) {
  const api = listApi(appId), path = listPath(appId)
  const hydrated = useHydrated()
  const interfaces = useResource<{ items: InterfaceSummary[]; canDesign: boolean }>(api)
  const [draft, setDraft] = useState<{ id: string; value: Draft } | null>(null)
  const write = usePublish(api + '/' + draft?.id, 0)
  return <OperatorFeaturePage currentPath="/app/records" title="">
    <div className="cr-page cr-interface-stack">
      <header className="cr-page-header">
        <a className="cr-link" href={'/app/records/' + appId}>Back to base</a>
        <h1>Interfaces</h1>
      </header>
      <ResourceState resource={interfaces.resource} retry={interfaces.refresh} operation="interface pages">{({ items, canDesign }) =>
        <section className="cr-card cr-interface-card">
          {items.length ? <ul className="cr-interface-list">{items.map(item => <li key={item.id}><a className="cr-link" href={path + '/' + item.id}>{item.title}</a></li>)}</ul>
            : <p>No interface pages are available.</p>}
          {canDesign && !draft && <button type="button" className="cr-button cr-button--primary" disabled={!hydrated} onClick={() => setDraft({ id: createUlid(), value: newDraft() })}>New interface page</button>}
          {canDesign && draft && <>
            {write.error && <p className="cr-notice" role="alert">{write.error}</p>}
            <InterfaceEditor api={api} initial={draft.value} busy={write.busy} onCancel={() => { setDraft(null); write.clear() }}
              onPublish={value => void write.publish({ kind: 'publish', ...value }, result => window.location.assign(path + '/' + result.id))} />
          </>}
        </section>
      }</ResourceState>
    </div>
  </OperatorFeaturePage>
}

export function InterfacePage({ appId, pageId }: { appId: string; pageId: string }) {
  const api = listApi(appId) + '/' + pageId
  const page = useResource<InterfacePageData>(api)
  return <OperatorFeaturePage currentPath="/app/records" title="">
    <div className="cr-page cr-interface-stack">
      <a className="cr-link" href={listPath(appId)}>All interfaces</a>
      <ResourceState resource={page.resource} retry={page.refresh} operation="interface page">
        {data => <CurrentPage key={data.version} appId={appId} api={api} current={data} onPublish={page.refresh} />}
      </ResourceState>
    </div>
  </OperatorFeaturePage>
}

function CurrentPage({ appId, api, current, onPublish }: { appId: string; api: string; current: InterfacePageData; onPublish(): void }) {
  const hydrated = useHydrated()
  const [editing, setEditing] = useState(false), [historyOpen, showHistory] = useState(false)
  const [version, chooseVersion] = useState<number | null>(null)
  const history = useResource<{ items: InterfaceHistory[] }>(historyOpen ? api + '/history' : null)
  const older = useResource<InterfacePageData>(version ? api + '/versions/' + version : null)
  const write = usePublish(api, current.version)
  return <>
    <header className="cr-page-header">
      <div><h1>{current.title}</h1><p>Version {current.version}</p></div>
      {current.editor && <div className="cr-interface-actions">
        <button type="button" className={button} disabled={!hydrated || editing || version !== null || write.busy} onClick={() => { setEditing(true); chooseVersion(null); showHistory(false); write.clear() }}>Edit page</button>
        <button type="button" className={button} aria-expanded={historyOpen} disabled={!hydrated || editing || write.busy}
          onClick={() => { showHistory(!historyOpen); chooseVersion(null); write.clear() }}>Version history</button>
      </div>}
    </header>
    {write.error && <p className="cr-notice" role="alert">{write.error}</p>}
    {historyOpen && <section className="cr-card cr-interface-card">
      <h2>Version history</h2>
      <ResourceState resource={history.resource} retry={history.refresh} operation="version history">{({ items }) =>
        <ul className="cr-interface-list">{items.map(item => <li key={item.version}>
          <span><strong>Version {item.version}</strong> · {item.title} · {item.authorName} · <Timestamp value={item.publishedAt} /></span>
          {item.version < current.version && <button type="button" className={button} aria-pressed={version === item.version} disabled={write.busy}
            onClick={() => { chooseVersion(item.version); write.clear() }}>Open version {item.version}</button>}
        </li>)}</ul>
      }</ResourceState>
    </section>}
    {editing && current.editor ? <InterfaceEditor api={listApi(appId)} initial={current.editor} busy={write.busy}
      onCancel={() => { setEditing(false); write.clear() }}
      onPublish={value => void write.publish({ kind: 'publish', ...value }, onPublish)} />
      : version ? <ResourceState resource={older.resource} retry={older.refresh} operation="earlier interface version">{page =>
        <>
          <section className="cr-card cr-interface-card">
            <h2>{page.title}</h2>
            <p>Version {page.version} · Read-only</p>
            <div className="cr-interface-actions">
              <button type="button" className="cr-button cr-button--primary" disabled={write.busy}
                onClick={() => void write.publish({ kind: 'restore', version: page.version }, onPublish)}>Restore as new version</button>
              <button type="button" className={button} disabled={write.busy} onClick={() => { chooseVersion(null); write.clear() }}>Back to published version</button>
            </div>
          </section>
          <PublishedLayout key={page.version} page={page} api={api} appId={appId} />
        </>
      }</ResourceState> : <PublishedLayout page={current} api={api} appId={appId} />}
  </>
}
