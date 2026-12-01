import type { SharedViewPage } from '../../domains/records/view-share/contracts'
import './shared-view-page.css'

type ProtectedActions = {
  busy: boolean
  goTo: (cursor?: string) => void
  download: () => void
}

export function SharedViewTable({ path, page, firstPage, protectedActions }: {
  path: string; page: SharedViewPage; firstPage: boolean; protectedActions?: ProtectedActions
}) {
  function pageControl(label: string, cursor?: string) {
    return protectedActions
      ? <button type="button" className="cr-button cr-button--quiet" disabled={protectedActions.busy} onClick={() => protectedActions.goTo(cursor)}>{label}</button>
      : <a className="cr-link" href={path + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')}>{label}</a>
  }

  return <>
    <header className="cr-section-title"><h1>{page.name}</h1><p>Read-only shared view</p></header>
    {page.allowCsv && <div>{protectedActions
      ? <button type="button" className="cr-button cr-button--quiet" disabled={protectedActions.busy} onClick={protectedActions.download}>Download CSV</button>
      : <a className="cr-button cr-button--quiet" href={path + '/csv'}>Download CSV</a>}</div>}
    {page.rows.length ? <div className="cr-shared-table" role="region" aria-label="Shared records" tabIndex={0}>
      <table aria-label={page.name}><thead><tr>{page.columns.map((label, index) => <th key={index} scope="col">{label}</th>)}</tr></thead>
        <tbody>{page.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div> : <p>No matching records.</p>}
    {(!firstPage || page.nextCursor) && <nav className="cr-actions" aria-label="Shared view pages">
      {!firstPage && pageControl('First page')}
      {page.nextCursor && pageControl('Next page', page.nextCursor)}
    </nav>}
  </>
}
