import { useState } from 'react'
import { readApi, useResource } from '../shared/api'
import type { PublicFormLink, PublicFormLinkAction } from '../../domains/records/public-forms/contracts'

export function PublicFormLinkControls({ formId }: { formId: string }) {
  const endpoint = `/api/v1/forms/${formId}/public-link`
  const { resource, refresh } = useResource<PublicFormLink>(endpoint)
  const [updated, setUpdated] = useState<PublicFormLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  if (resource.state === 'not_found' || resource.state === 'forbidden') return null
  const link = updated ?? resource.data
  if (!link) return resource.state === 'failed' ? <button type="button" className="cr-button cr-button--quiet" onClick={refresh}>Retry public link</button> : null

  async function change(action: PublicFormLinkAction) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { data } = await readApi<PublicFormLink>(endpoint, { method: 'POST', body: JSON.stringify({ action }) })
      setUpdated(data)
      setMessage(action === 'close' ? 'Public link closed.' : action === 'rotate' ? 'Public link replaced.' : 'Public link published.')
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'The public link could not be changed.') }
    finally { setBusy(false) }
  }
  async function copy(url: string) {
    setError('')
    try {
      await navigator.clipboard.writeText(url)
      setMessage('Public link copied.')
    } catch { setError('Copy the address from Open public form.') }
  }

  return <div className="cr-stack">
    {link.publishProblem && <p className="cr-muted">{link.publishProblem}</p>}
    <div className="cr-actions">{link.url ? <>
      <a className="cr-button cr-button--quiet" href={link.url} rel="noreferrer">Open public form</a>
      <button type="button" className="cr-button cr-button--quiet" onClick={() => void copy(link.url!)}>Copy link</button>
      <button type="button" className="cr-button cr-button--quiet" disabled={busy} onClick={() => void change('rotate')}>Rotate</button>
      <button type="button" className="cr-button cr-button--quiet" disabled={busy} onClick={() => void change('close')}>Close</button>
    </> : <button type="button" className="cr-button cr-button--quiet" disabled={busy || !!link.publishProblem} onClick={() => void change('publish')}>Publish</button>}</div>
    {message && <p role="status">{message}</p>}
    {error && <p className="cr-error" role="alert">{error}</p>}
  </div>
}
