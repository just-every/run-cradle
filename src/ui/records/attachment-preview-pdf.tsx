import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'

export function PdfPreview({ url, filename }: { url: string; filename: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [document, setDocument] = useState<{ pdf: PDFDocumentProxy; annotationMode: number }>()
  const [page, setPage] = useState(1)
  const [painted, setPainted] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    let loading: PDFDocumentLoadingTask | undefined
    void (async () => {
      const [library, worker, { PdfBinaryDataFactory }] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        import('./attachment-preview-pdf-assets'),
      ])
      if (!active) return
      library.GlobalWorkerOptions.workerSrc = worker.default
      loading = library.getDocument({ url, BinaryDataFactory: PdfBinaryDataFactory })
      const pdf = await loading.promise
      if (active) setDocument({ pdf, annotationMode: library.AnnotationMode.DISABLE })
    })().catch(() => { if (active) setFailed(true) })
    return () => { active = false; void loading?.destroy() }
  }, [url])

  useEffect(() => {
    const target = canvas.current
    if (!document || !target) return
    let active = true
    let render: RenderTask | undefined
    void (async () => {
      const source = await document.pdf.getPage(page)
      if (!active) return
      const { width, height } = source.getViewport({ scale: 1 })
      const viewport = source.getViewport({ scale: 1400 / Math.max(width, height) })
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      render = source.render({ canvas: target, viewport, annotationMode: document.annotationMode })
      await render.promise
      if (active) setPainted(page)
    })().catch(() => { if (active) setFailed(true) })
    return () => { active = false; render?.cancel() }
  }, [document, page])

  if (failed) return <p role="status">PDF preview unavailable.</p>
  const pages = document?.pdf.numPages ?? 0
  return <div className="cr-attachment-pdf">
    {pages > 1 && <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>
      <span role="status">Page {page} of {pages}</span>
      <button type="button" className="cr-button cr-button--quiet" disabled={page === pages} onClick={() => setPage(page + 1)}>Next page</button>
    </div>}
    {painted !== page && <p role="status">Rendering PDF…</p>}
    <canvas ref={canvas} role="img" aria-label={`${filename}, page ${page}`} hidden={painted !== page} />
  </div>
}
