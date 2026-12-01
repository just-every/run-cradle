import type { DecodeHintType as Hint } from '@zxing/library'
import { useEffect, useRef, useState } from 'react'
import { barcodeValue } from '../../domains/records/barcode'

declare const __CRADLE_BARCODE_IMAGE_BYTES__: number

async function readBarcode(file: File) {
  const imageLimit = __CRADLE_BARCODE_IMAGE_BYTES__
  if (file.size > imageLimit) throw new Error(`Choose an image no larger than ${imageLimit / (1024 * 1024)} MiB.`)
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('This image could not be opened.') })
  try {
    const { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } = await import('@zxing/library')
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Image scanning is unavailable in this browser.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const { width, height } = canvas
    const rgba = context.getImageData(0, 0, width, height).data
    const luminance = new Uint8ClampedArray(width * height)
    for (let pixel = 0; pixel < luminance.length; pixel++) {
      const offset = pixel * 4
      luminance[pixel] = (rgba[offset]! + 2 * rgba[offset + 1]! + rgba[offset + 2]!) >> 2
    }
    const hints = new Map<Hint, unknown>([
      [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.CODE_128, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.EAN_8, BarcodeFormat.EAN_13, BarcodeFormat.QR_CODE]],
      [DecodeHintType.TRY_HARDER, true],
    ])
    const decode = (bytes: Uint8ClampedArray, w: number, h: number) =>
      new MultiFormatReader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(bytes, w, h))), hints).getText()
    let text: string
    try { text = decode(luminance, width, height) }
    catch {
      // A portrait photo may put a linear code across the short side of the image.
      const rotated = new Uint8ClampedArray(luminance.length)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) rotated[x * height + height - 1 - y] = luminance[y * width + x]!
      }
      try { text = decode(rotated, height, width) }
      catch { throw new Error('No barcode or QR code found. Try a sharp image with the whole code visible.') }
    }
    return barcodeValue(text)
  } finally { bitmap.close() }
}

export function BarcodeScan({ label, onScan }: { label: string; onScan(value: string): void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const generation = useRef(0)
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan
  useEffect(() => () => { generation.current++ }, [])

  async function scan(file: File) {
    const attempt = ++generation.current
    setBusy(true)
    setError('')
    try {
      const value = await readBarcode(file)
      if (attempt === generation.current) { onScanRef.current(value); setOpen(false); trigger.current?.focus() }
    } catch (cause) {
      if (attempt === generation.current) setError(cause instanceof Error ? cause.message : 'Could not scan this image.')
    } finally {
      if (attempt === generation.current) setBusy(false)
    }
  }

  return <div className="cr-stack">
    <button ref={trigger} type="button" className="cr-button cr-button--quiet" aria-expanded={open} onClick={() => {
      generation.current++
      setOpen(!open)
      setBusy(false)
      setError('')
    }}>{label}</button>
    {open && <div className="cr-stack">
      <label className="cr-field">Take a barcode photo<input type="file" accept="image/*" capture="environment" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void scan(file)
      }} /></label>
      <label className="cr-field">Choose barcode image<input type="file" accept="image/*" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void scan(file)
      }} /></label>
      {busy && <p role="status">Reading barcode…</p>}
      {error && <p role="alert" className="cr-error">{error}</p>}
    </div>}
  </div>
}
