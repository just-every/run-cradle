import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import type { ComponentProps } from 'react'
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

export function RichTextInput({ value, onChange, ...props }: Omit<ComponentProps<'textarea'>, 'value' | 'onChange'> & {
  value: string
  onChange: (value: string) => void
}) {
  const hint = `${props.id}-markdown`
  return <div className="cr-rich-text-editor">
    <textarea {...props} aria-describedby={[props['aria-describedby'], hint].filter(Boolean).join(' ')}
      rows={6} value={value} onChange={event => onChange(event.target.value)} />
    <small id={hint}>Use Markdown to format this note.</small>
    <details>
      <summary>Preview formatting</summary>
      <RichText source={value} />
    </details>
  </div>
}
