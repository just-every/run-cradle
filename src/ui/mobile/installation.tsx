import { useEffect, useState, useSyncExternalStore } from 'react'

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let pendingPrompt: InstallPrompt | null = null
let worker: Promise<ServiceWorkerRegistration> | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function setPrompt(prompt: InstallPrompt | null) {
  pendingPrompt = prompt
  listeners.forEach(listener => listener())
}

export function registerWorkspaceWorker() {
  if (!worker) worker = navigator.serviceWorker.register('/service-worker.js', { scope: '/app' })
    .catch(error => { worker = undefined; throw error })
  return worker
}

export function useWorkspaceInstallation() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const offer = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPrompt) }
    const installed = () => setPrompt(null)
    window.addEventListener('beforeinstallprompt', offer)
    window.addEventListener('appinstalled', installed)
    void registerWorkspaceWorker().catch(() => { /* The device controls surface registration failures. */ })
    return () => {
      window.removeEventListener('beforeinstallprompt', offer)
      window.removeEventListener('appinstalled', installed)
    }
  }, [])
}

export function InstallWorkspace() {
  const prompt = useSyncExternalStore(subscribe, () => pendingPrompt, () => null)
  const [standalone, setStandalone] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const display = window.matchMedia('(display-mode: standalone)')
    const update = () => setStandalone(display.matches || Boolean((navigator as Navigator & {standalone?: boolean}).standalone))
    update()
    setReady(true)
    display.addEventListener('change', update)
    return () => display.removeEventListener('change', update)
  }, [])
  if (!ready || standalone) return null
  return <div className="cr-stack">
    {prompt ? <button type="button" className="cr-button cr-button--quiet" onClick={() => {
      setError('')
      setPrompt(null)
      void prompt.prompt().catch(() => setError('The install prompt could not open. Use your browser menu to install Cradle.'))
    }}>Install Cradle</button> : <p className="cr-muted">Use your browser menu to install Cradle or add it to your Home Screen.</p>}
    {error && <p className="cr-error" role="alert">{error}</p>}
  </div>
}
