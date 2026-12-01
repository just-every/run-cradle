const previewMedia = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'application/pdf': 'pdf',
  'audio/mpeg': 'audio',
  'audio/mp4': 'audio',
  'audio/ogg': 'audio',
  'audio/wav': 'audio',
  'audio/x-wav': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
} as const

type PreviewType = keyof typeof previewMedia
type PreviewKind = typeof previewMedia[PreviewType]

export function previewKind(mediaType: string): PreviewKind | undefined {
  return Object.hasOwn(previewMedia, mediaType) ? previewMedia[mediaType as PreviewType] : undefined
}
