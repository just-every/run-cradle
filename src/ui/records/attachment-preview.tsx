import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { FileObject } from '../../domains/evidence/contracts'
import { previewKind } from '../../domains/evidence/preview-media'
import { useResource } from '../shared/api'
import './attachment-preview.css'

const PdfPreview = lazy(() => import('./attachment-preview-pdf'))

export function AttachmentPreview({ fileId, showFilename }: { fileId: string; showFilename: boolean }) {
  const [open, setOpen] = useState(false)
  const path = `/api/v1/files/${encodeURIComponent(fileId)}`
  const { resource } = useResource<FileObject>(showFilename || open ? path : null)
  const file = resource.state === 'ready' ? resource.data : undefined
  const kind = file?.state === 'available' ? previewKind(file.mediaType) : undefined
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const node = dialog.current
    if (!open || !node) return
    const revoked = () => setOpen(false)
    node.showModal()
    document.addEventListener('cradle:session-revoked', revoked)
    return () => {
      node.close()
      document.removeEventListener('cradle:session-revoked', revoked)
    }
  }, [open])

  return <span className="cr-attachment">
    {showFilename && file && <span className="cr-attachment__name">{file.filename}</span>}
    {(!file || kind) && <button type="button" className="cr-link" onClick={() => setOpen(true)}
      aria-label={file ? `Preview ${file.filename}` : 'Preview attachment'}>Preview</button>}
    <a className="cr-link" href={`${path}/content`} aria-label={file ? `Download ${file.filename}` : 'Download attachment'}>Download</a>
    {open && <dialog ref={dialog} className="cr-dialog cr-attachment-dialog" aria-label={file ? `Preview ${file.filename}` : 'Attachment preview'}
      onCancel={event => { event.preventDefault(); setOpen(false) }}>
      <header><h2>{file?.filename ?? 'Attachment preview'}</h2><button type="button" className="cr-button cr-button--quiet" onClick={() => setOpen(false)}>Close</button></header>
      {resource.state === 'loading' ? <p role="status">Loading preview…</p> :
        file && kind ? <PreviewBody url={`${path}/preview`} kind={kind} filename={file.filename} /> :
        <p role="status">Preview unavailable.</p>}
    </dialog>}
  </span>
}

function PreviewBody({ url, kind, filename }: { url: string; kind: NonNullable<ReturnType<typeof previewKind>>; filename: string }) {
  const [failed, setFailed] = useState(false)
  const onError = () => setFailed(true)
  if (failed) return <p role="status">Preview unavailable.</p>
  if (kind === 'image') return <img src={url} alt={filename} onError={onError} />
  if (kind === 'audio') return <audio src={url} aria-label={filename} controls preload="metadata" onError={onError} />
  if (kind === 'video') return <video src={url} aria-label={filename} controls playsInline preload="metadata" onError={onError} />
  return <Suspense fallback={<p role="status">Loading preview…</p>}><PdfPreview url={url} filename={filename} /></Suspense>
}
