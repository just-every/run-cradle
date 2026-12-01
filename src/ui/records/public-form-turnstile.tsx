import { useEffect, useRef, useState } from 'react'
import { turnstileAction, turnstileOrigin } from '../../domains/records/public-forms/contracts'

type Turnstile = {
  render(element: HTMLElement, options: {
    sitekey: string; action: string; size: 'flexible'; callback: (token: string) => void
    'expired-callback': () => void; 'error-callback': () => void
  }): string
  remove(id: string): void
}

let loading: Promise<Turnstile> | undefined
function loadTurnstile() {
  if (loading) return loading
  loading = new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = `${turnstileOrigin}/turnstile/v0/api.js?render=explicit`
    script.referrerPolicy = 'no-referrer'
    script.async = true
    script.onload = () => {
      const turnstile = (window as Window & { turnstile?: Turnstile }).turnstile
      if (turnstile) resolve(turnstile)
      else reject(Error('Turnstile did not load.'))
    }
    script.onerror = () => reject(Error('Turnstile did not load.'))
    document.head.appendChild(script)
  })
  return loading
}

export function PublicFormTurnstile({ siteKey, onToken }: { siteKey: string; onToken: (token: string) => void }) {
  const element = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    let widget: { api: Turnstile; id: string } | undefined
    void loadTurnstile().then(api => {
      if (!current || !element.current) return
      widget = { api, id: api.render(element.current, {
        sitekey: siteKey, action: turnstileAction, size: 'flexible',
        callback: token => { if (current) { onToken(token); setFailed(false) } },
        'expired-callback': () => { if (current) onToken('') },
        'error-callback': () => { if (current) { setFailed(true); onToken('') } },
      }) }
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false; if (widget) widget.api.remove(widget.id) }
  }, [siteKey, onToken])
  return <><div ref={element} />{failed && <p className="cr-error" role="alert">Verification could not load. Refresh this page to try again.</p>}</>
}
