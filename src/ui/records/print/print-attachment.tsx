import { useEffect, useState } from 'react'
import type { FileObject } from '../../../domains/evidence/contracts'
import { readApi } from '../../shared/api'
import { sessionFetch } from '../../shared/session-fetch'
import { recordImageTypes } from '../gallery-cover'

export function PrintAttachment({ fileId }: { fileId: string }) {
  const [file, setFile] = useState<{ name: string; image?: string; warning?: string } | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    let image: string | undefined
    const path = `/api/v1/files/${encodeURIComponent(fileId)}`
    async function load() {
      const { data } = await readApi<FileObject>(path, { cache: 'no-store' }, abort.signal)
      const name = data.filename
      if (data.state !== 'available') return { name, warning: 'Attachment unavailable' }
      if (!recordImageTypes.has(data.mediaType)) return { name }
      const response = await sessionFetch(`${path}/content`, { cache: 'no-store', signal: abort.signal })
      if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== data.mediaType) {
        return { name, warning: 'Thumbnail unavailable' }
      }
      const blob = await response.blob()
      abort.signal.throwIfAborted()
      image = URL.createObjectURL(blob)
      return { name, image }
    }
    void load().then(result => {
      if (!abort.signal.aborted) setFile(result)
    }, () => {
      if (!abort.signal.aborted) setFile({ name: 'Attachment unavailable' })
    })
    return () => {
      abort.abort()
      if (image) URL.revokeObjectURL(image)
    }
  }, [fileId])

  if (!file) return <span aria-busy="true">Reading attachment…</span>
  return <span className="cr-print-attachment">
    {file.image && <img src={file.image} alt="" onError={() => setFile({ name: file.name, warning: 'Thumbnail unavailable' })} />}
    <span>{file.name}{file.warning && <> · {file.warning}</>}</span>
  </span>
}
