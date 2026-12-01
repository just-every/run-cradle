const assetDirectories = {
  cMapUrl: 'cmaps',
  standardFontDataUrl: 'standard_fonts',
  wasmUrl: 'wasm',
} as const

const assets = import.meta.glob<string>(
  [
    '/node_modules/pdfjs-dist/cmaps/*.bcmap',
    '/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
    '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm',
  ],
  { eager: true, exhaustive: true, import: 'default', query: '?url&no-inline' },
)

// Resolve PDF.js asset names through Vite's same-origin build output.
export class PdfBinaryDataFactory {
  async fetch({ kind, filename }: { kind: keyof typeof assetDirectories; filename: string }) {
    const url = assets[`/node_modules/pdfjs-dist/${assetDirectories[kind]}/${filename}`]
    if (!url) throw new Error(`Unsupported PDF resource: ${filename}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not load PDF resource: ${filename}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}
