/** A media player requests one byte range at a time. An invalid or multiple
 * range can be ignored, while a valid range outside the file gets a 416. */
export function previewRange(header: string | null, size: number): { offset: number; length: number } | 'unsatisfiable' | undefined {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/i)
  if (!match) return
  const [, start, end] = match
  if (!start) {
    if (!end) return
    const length = Math.min(Number(end), size)
    return length > 0 ? { offset: size - length, length } : 'unsatisfiable'
  }
  const offset = Number(start)
  const last = end ? Number(end) : size - 1
  if (end && last < offset) return
  if (offset >= size) return 'unsatisfiable'
  return { offset, length: Math.min(last, size - 1) - offset + 1 }
}
