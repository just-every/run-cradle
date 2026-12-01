import { useId, useState, type KeyboardEvent } from 'react'
import { useHydrated } from '@tanstack/react-router'
import type { Field } from '../../../domains/records/contracts'
import type { InterfaceDetailData, InterfaceGridData, InterfacePageData, InterfaceRecord } from '../../../domains/records/interfaces/definition'
import { useResource } from '../../shared/api'
import { ResourceState } from '../../shared/presentation'
import { CellDisplay } from '../record-fields'

export function PublishedLayout({ api, appId, page }: { api: string; appId: string; page: InterfacePageData }) {
  const [active, setActive] = useState(0), group = useId()
  const hydrated = useHydrated()
  const tab = page.tabs[active]!
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = page.tabs.length - 1
    const next = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
    setActive(next)
  }
  return <>
    <div className="cr-interface-tabs" role="tablist" aria-label="Page tabs">
      {page.tabs.map((item, index) => <button key={item.id} id={group + item.id}
        role="tab" type="button" className="cr-button cr-button--quiet" disabled={!hydrated} aria-selected={active === index}
        aria-controls={group + '-panel-' + item.id} tabIndex={active === index ? 0 : -1}
        onClick={() => setActive(index)} onKeyDown={event => tabKey(event, index)}>{item.title}</button>)}
    </div>
    {page.tabs.map(item => <div key={item.id} id={group + '-panel-' + item.id} role="tabpanel"
      aria-labelledby={group + item.id} tabIndex={0} hidden={item.id !== tab.id}>
      {item.id === tab.id && <div className="cr-interface-grid">
        {tab.sections.map(part => <GridSection key={part.id} title={part.title} showDetails={part.showDetails} appId={appId}
          endpoint={api + '/versions/' + page.version + '/sections/' + part.id} />)}
      </div>}
    </div>)}
  </>
}

function GridSection({ endpoint, appId, title, showDetails }: { endpoint: string; appId: string; title: string; showDetails: boolean }) {
  const [cursors, setCursors] = useState<string[]>([]), [selected, setSelected] = useState<string | null>(null)
  const cursor = cursors.at(-1)
  const query = new URLSearchParams(cursor ? { cursor } : {})
  const grid = useResource<InterfaceGridData>(endpoint + (cursor ? '?' + query : ''))
  const detail = useResource<InterfaceDetailData>(selected ? endpoint + '?' + new URLSearchParams({ ...Object.fromEntries(query), recordId: selected }) : null)
  const heading = useId()
  return <section className="cr-card cr-interface-card" aria-labelledby={heading}>
    <h2 id={heading}>{title}</h2>
    <ResourceState resource={grid.resource} operation="saved grid" retry={grid.refresh}>{({ rows, fields, nextCursor }) => <>
      {!rows.length ? <p>No records match this grid.</p> : <div className="cr-interface-table" tabIndex={0} role="region" aria-label={title + ' grid'}>
        <table className="cr-table"><thead><tr>
          {fields.map(field => <th key={field.id} scope="col">{field.label}</th>)}
          {showDetails && <th scope="col">Record details</th>}
        </tr></thead><tbody>
          {rows.map((row, index) => <tr key={row.id}>
            {fields.map(field => <td key={field.id}><Value appId={appId} field={field} row={row} /></td>)}
            {showDetails && <td><button type="button" className="cr-button cr-button--quiet" aria-label={'View details for row ' + (index + 1)}
              aria-pressed={selected === row.id} onClick={() => setSelected(row.id)}>View details</button></td>}
          </tr>)}
        </tbody></table>
        {!showDetails && !fields.length && <p>No grid fields are available.</p>}
      </div>}
      {(cursors.length > 0 || nextCursor) && <div className="cr-interface-actions">
        <button type="button" className="cr-button cr-button--quiet" disabled={!cursors.length}
          onClick={() => { setSelected(null); setCursors(cursors.slice(0, -1)) }}>Previous rows</button>
        <button type="button" className="cr-button cr-button--quiet" disabled={!nextCursor}
          onClick={() => { if (nextCursor) { setSelected(null); setCursors([...cursors, nextCursor]) } }}>Next rows</button>
      </div>}
      {selected && <section className="cr-interface-details" aria-label="Record details">
        <div className="cr-interface-actions"><h3>Record details</h3><button type="button" className="cr-button cr-button--quiet" onClick={() => setSelected(null)}>Close details</button></div>
        <ResourceState resource={detail.resource} operation="record details" retry={detail.refresh}>
          {data => <dl>{data.fields.map(field => <div key={field.id}><dt>{field.label}</dt><dd><Value appId={appId} field={field} row={data.row} /></dd></div>)}</dl>}
        </ResourceState>
      </section>}
    </>}</ResourceState>
    {grid.resource.state === 'failed' && cursors.length > 0 && <button type="button" className="cr-button cr-button--quiet"
      onClick={() => { setSelected(null); setCursors([]) }}>Return to first rows</button>}
  </section>
}

function Value({ appId, field, row }: { appId: string; field: Field; row: InterfaceRecord }) {
  return <CellDisplay appId={appId} field={field} cell={row.fields[field.id]} />
}
