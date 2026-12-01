import { useState, type FormEvent } from 'react'
import type { EntitySchema, View } from '../../domains/records/contracts'
import type { ViewLink } from '../../domains/records/view-share/contracts'
import { readApi, useResource } from '../shared/api'
import { ResourceState } from '../shared/presentation'
import { CopyViewEmbed, EmbedOriginsField } from './view-share-embed'

type PublishedLink = { id: string; url: string; embedOrigins: string[] }

export function ViewShareSettings({ view, schema }: { view: View; schema: EntitySchema }) {
  const [open, setOpen] = useState(false)
  const [published, setPublished] = useState<PublishedLink>(), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const endpoint = `/api/v1/views/${view.id}/share-links`
  const links = useResource<{ items: ViewLink[] }>(open ? endpoint : null)
  const columns = view.fields.flatMap(id => schema.fields.find(field => field.id === id) ?? [])

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget, values = new FormData(form), fieldIds = values.getAll('column')
    const password = String(values.get('password') ?? ''), expiry = String(values.get('expiry') ?? '')
    const embedOrigins = String(values.get('embedOrigins') ?? '').split('\n').map(origin => origin.trim()).filter(Boolean)
    if (!fieldIds.length) {
      setError('Select at least one column.')
      return
    }
    setError('')
    setBusy(true)
    try {
      const { data } = await readApi<PublishedLink>(endpoint, {
        method: 'POST', body: JSON.stringify({ fieldIds, ...(password ? { password } : {}),
          ...(expiry ? { expiresAt: new Date(expiry).toISOString() } : {}), allowCsv: values.has('csv'), embedOrigins }),
      })
      setPublished(data)
      form.reset()
      links.refresh()
    } catch (problem) {
      setError((problem as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function revoke(id: string) {
    setError('')
    setBusy(true)
    try {
      await readApi(`${endpoint}/${id}`, { method: 'DELETE' })
      setPublished(current => current?.id === id ? undefined : current)
      links.refresh()
    } catch (problem) {
      setError((problem as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <section className="cr-stack">
    <div><button type="button" className="cr-button cr-button--quiet" aria-expanded={open} onClick={() => setOpen(!open)}>Share view</button></div>
    {open && <div className="cr-records-panel cr-stack">
      <h3>Read-only links</h3>
      <p>Anyone with a link can open it without signing in. Records stay live. Changes to the saved view or table definition require a new link.</p>
      <form className="cr-stack" method="post" action={endpoint} onSubmit={publish}>
        <fieldset className="cr-stack" disabled={busy || !columns.length}>
          <legend>Visible columns</legend>
          {columns.map(field => <label className="cr-choice" key={field.id}><input type="checkbox" name="column" value={field.id} defaultChecked />{field.label}</label>)}
        </fieldset>
        <label className="cr-field">Password (optional)<input type="password" name="password" maxLength={256} autoComplete="new-password" /></label>
        <label className="cr-field">Expiry (optional, your local time)<input type="datetime-local" name="expiry" /></label>
        <label className="cr-choice"><input type="checkbox" name="csv" />Allow viewers to copy data and download CSV</label>
        <EmbedOriginsField />
        <div><button type="submit" className="cr-button" disabled={busy || !columns.length}>Publish link</button></div>
      </form>
      {published && <label className="cr-field">Share URL (shown once)<input readOnly value={published.url} onFocus={event => event.target.select()} /></label>}
      {!!published?.embedOrigins.length && <CopyViewEmbed key={published.url} url={published.url} />}
      {error && <p className="cr-error" role="alert">{error}</p>}
      <ResourceState resource={links.resource} operation="share links" retry={links.refresh}>{data => data.items.length ? <ul>
        {data.items.map(link => <li key={link.id} className="cr-stack">
          <span>{new Date(link.createdAt).toLocaleString()} · {link.passwordProtected ? 'Password protected' : 'Open by link'} · {link.allowCsv ? 'CSV enabled' : 'CSV disabled'}</span>
          {link.expiresAt && <span>Expires {new Date(link.expiresAt).toLocaleString()}</span>}
          <span>{link.embedOrigins.length ? `Embeds allowed on ${link.embedOrigins.join(', ')}` : 'Embedding disabled'}</span>
          {!link.revokedAt && link.definitionChanged && <span>Publish a new link for the current view.</span>}
          {link.revokedAt ? <span>Revoked</span> : <div><button type="button" className="cr-button cr-button--quiet" disabled={busy} onClick={() => void revoke(link.id)}>Revoke link</button></div>}
        </li>)}
      </ul> : <p>No links have been published.</p>}</ResourceState>
    </div>}
  </section>
}
