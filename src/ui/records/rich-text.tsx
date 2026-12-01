import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { useRef, useState, type ComponentProps } from 'react'
import './rich-text.css'

function linkUrl(href: string) {
  try {
    const { protocol } = new URL(href, 'https://cradle.invalid')
    if (['http:', 'https:', 'mailto:'].includes(protocol)) return href
  } catch {
    // Leave malformed destinations unlinked.
  }
  return ''
}

export function RichText({ source }: { source: string }) {
  return <div className="cr-rich-text">
    <Markdown remarkPlugins={[gfm]} skipHtml disallowedElements={['img']} transformLinkUri={linkUrl}
      components={{ a: ({ href, children }) => href ? <a className="cr-link" href={href} rel="noreferrer">{children}</a> : <>{children}</> }}>
      {source}
    </Markdown>
  </div>
}

const formats = [
  { label: 'Bold', before: '**', after: '**' },
  { label: 'Italic', before: '_', after: '_' },
  { label: 'Strikethrough', before: '~~', after: '~~' },
  { label: 'Inline code', before: '`', after: '`' },
  { label: 'Link', before: '[', after: '](https://example.com)' },
  { label: 'Heading 1', before: '# ', block: true },
  { label: 'Heading 2', before: '## ', block: true },
  { label: 'Heading 3', before: '### ', block: true },
  { label: 'Bulleted list', before: '- ', block: true },
  { label: 'Numbered list', before: '1. ', block: true },
  { label: 'Checklist', before: '- [ ] ', block: true },
  { label: 'Block quote', before: '> ', block: true },
  { label: 'Code block', before: '```\n', after: '\n```', block: true },
]

export function RichTextInput({ value, onChange, ...props }: Omit<ComponentProps<'textarea'>, 'value' | 'onChange'> & {
  value: string
  onChange: (value: string) => void
}) {
  const hint = `${props.id}-markdown`
  const input = useRef<HTMLTextAreaElement>(null)
  const [formatIndex, setFormatIndex] = useState(0)

  function applyFormat() {
    const textarea = input.current!
    const format = formats[formatIndex]!
    const source = textarea.value
    let { selectionStart: start, selectionEnd: end } = textarea
    if (format.block) {
      start = start > 0 ? source.lastIndexOf('\n', start - 1) + 1 : 0
      const lineEnd = source.indexOf('\n', end)
      end = lineEnd < 0 ? source.length : lineEnd
    }
    const selection = source.slice(start, end)
    const formatted = format.block && !format.after
      ? selection.split('\n').map(line => format.before + line).join('\n')
      : format.before + selection + (format.after ?? '')
    onChange(source.slice(0, start) + formatted + source.slice(end))
    requestAnimationFrame(() => {
      textarea.focus()
      const innerStart = start + format.before.length
      textarea.setSelectionRange(innerStart, format.block && !format.after ? start + formatted.length : innerStart + selection.length)
    })
  }

  return <div className="cr-rich-text-editor">
    <div className="cr-markdown-tools">
      <select aria-label="Markdown format" value={formatIndex} onChange={event => setFormatIndex(Number(event.target.value))}>
        {formats.map(({ label }, index) => <option key={label} value={index}>{label}</option>)}
      </select>
      <button type="button" className="cr-button cr-button--quiet" onClick={applyFormat}>Apply format</button>
    </div>
    <textarea {...props} ref={input} aria-describedby={[props['aria-describedby'], hint].filter(Boolean).join(' ')}
      rows={6} value={value} onChange={event => onChange(event.target.value)} />
    <small id={hint}>Use Markdown to format this note.</small>
    <details>
      <summary>Preview formatting</summary>
      <RichText source={value} />
    </details>
  </div>
}
