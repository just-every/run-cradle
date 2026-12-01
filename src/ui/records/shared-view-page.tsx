import { useState, type FormEvent } from 'react'
import type { SharedViewPage } from '../../domains/records/view-share/contracts'
import './shared-view-page.css'

export function SharedViewPassword({ path }: { path: string }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    setError('')
    setBusy(true)
    try {
      const response = await fetch(path + '/unlock', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
      })
      if (response.ok) {
        window.location.replace(path)
        return
      }
      setError(response.status === 401 ? 'Incorrect password.' : response.status === 429 ? 'Too many attempts. Try again later.' : 'This shared view could not be opened.')
    } catch {
      setError('Could not reach Cradle. Try again.')
    }
    setBusy(false)
  }

  return <form className="cr-stack cr-shared-password" method="post" action={path + '/unlock'} onSubmit={unlock}>
    <h1>Open shared view</h1>
    <label className="cr-field">Password<input type="password" name="password" required maxLength={256} autoComplete="current-password" /></label>
    {error && <p className="cr-error" role="alert">{error}</p>}
    <div><button className="cr-button" type="submit" disabled={busy}>{busy ? 'Opening…' : 'Open view'}</button></div>
  </form>
}

export function SharedViewTable({ path, page, firstPage }: { path: string; page: SharedViewPage; firstPage: boolean }) {
  return <>
    <header className="cr-section-title"><h1>{page.name}</h1><p>Read-only shared view</p></header>
    {page.allowCsv && <div><a className="cr-button cr-button--quiet" href={path + '/csv'}>Download CSV</a></div>}
    {page.rows.length ? <div className="cr-shared-table" role="region" aria-label="Shared records" tabIndex={0}>
      <table aria-label={page.name}><thead><tr>{page.columns.map((label, index) => <th key={index} scope="col">{label}</th>)}</tr></thead>
        <tbody>{page.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div> : <p>No matching records.</p>}
    {(!firstPage || page.nextCursor) && <nav className="cr-actions" aria-label="Shared view pages">
      {!firstPage && <a className="cr-link" href={path}>First page</a>}
      {page.nextCursor && <a className="cr-link" href={path + '?cursor=' + encodeURIComponent(page.nextCursor)}>Next page</a>}
    </nav>}
  </>
}
