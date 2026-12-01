import { useEffect, useRef, useState } from 'react'
import { AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

export default function PdfPreview({ url, filename }: { url: string; filename: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [page, setPage] = useState(1)
  const [painted, setPainted] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    const loading = getDocument({ url, maxImageSize: 16_000_000 })
    void loading.promise.then(document => { if (active) setPdf(document) }, () => { if (active) setFailed(true) })
    return () => { active = false; void loading.destroy() }
  }, [url])

  useEffect(() => {
    const target = canvas.current
    if (!pdf || !target) return
    let active = true
    let render: RenderTask | undefined
    void (async () => {
      const source = await pdf.getPage(page)
      if (!active) return
      const { width, height } = source.getViewport({ scale: 1 })
      const viewport = source.getViewport({ scale: 1400 / Math.max(width, height) })
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      render = source.render({ canvas: target, viewport, annotationMode: AnnotationMode.DISABLE })
      await render.promise
      if (active) setPainted(page)
    })().catch(() => { if (active) setFailed(true) })
    return () => { active = false; render?.cancel() }
  }, [pdf, page])

  if (failed) return <p role="status">PDF preview unavailable.</p>
  return <div className="cr-attachment-pdf">
    {pdf && pdf.numPages > 1 && <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>
      <span role="status">Page {page} of {pdf.numPages}</span>
      <button type="button" className="cr-button cr-button--quiet" disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>Next page</button>
    </div>}
    {painted !== page && <p role="status">Rendering PDF…</p>}
    <canvas ref={canvas} role="img" aria-label={`${filename}, page ${page}`} hidden={painted !== page} />
  </div>
}
