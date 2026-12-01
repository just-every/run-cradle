import { useId, useState } from 'react'
import { maxEmbedOrigins } from '../../domains/records/view-share/contracts'

export function EmbedOriginsField() {
  const id = useId()
  return <div className="cr-field">
    <label htmlFor={id}>Allowed embed origins (optional)</label>
    <textarea id={id} name="embedOrigins" aria-describedby={`${id}-help`} rows={3} maxLength={maxEmbedOrigins * 256} placeholder="https://portal.example.com" />
    <small id={`${id}-help`}>Enter up to {maxEmbedOrigins} origins, one per line. Use HTTPS except for local loopback sites. Include any non-default port. Leave blank to block embedding. To change the list, revoke this link and publish a new one.</small>
  </div>
}

export function CopyViewEmbed({ url }: { url: string }) {
  const [feedback, setFeedback] = useState('')
  const snippet = `<iframe src="${new URL(url).href}" title="Shared Cradle view" height="480" style="width: 100%; border: 0" referrerpolicy="no-referrer"></iframe>`

  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet)
      setFeedback('Embed code copied.')
    } catch {
      setFeedback('Select the embed code and copy it manually.')
    }
  }

  return <div className="cr-stack">
    <label className="cr-field">Iframe embed code (shown once)<textarea readOnly rows={3} value={snippet} onFocus={event => event.target.select()} /></label>
    <div><button type="button" className="cr-button cr-button--quiet" onClick={() => void copy()}>Copy embed code</button></div>
    {feedback && <p role="status">{feedback}</p>}
  </div>
}
