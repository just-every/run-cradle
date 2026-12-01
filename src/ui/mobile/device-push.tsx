import { useEffect, useState } from 'react'
import { readApi } from '../shared/api'
import { registerWorkspaceWorker } from './installation'

const endpoint = '/api/notifications/push'
type PushStatus = { enabled: boolean; deliveryFailed: boolean }
type Device = { registration: ServiceWorkerRegistration; publicKey: string }
type State = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; device: Device; status: PushStatus }

function updateSubscription(action: 'status' | 'enable' | 'disable', subscription: PushSubscription) {
  return readApi<PushStatus>(endpoint, { method: 'POST', body: JSON.stringify({ action, endpoint: subscription.endpoint }) })
}

export function DevicePush() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
      setState({ kind: 'unavailable' })
      return
    }
    let active = true
    const worker = registerWorkspaceWorker().then(() => navigator.serviceWorker.ready)
    const key = readApi<{ publicKey: string }>(endpoint)
    void Promise.all([worker, key]).then(async ([registration, { data }]) => {
      const existing = await registration.pushManager.getSubscription()
      const status = existing ? (await updateSubscription('status', existing)).data : { enabled: false, deliveryFailed: false }
      if (active) setState({ kind: 'ready', device: { registration, publicKey: data.publicKey }, status })
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : 'Could not read device notification settings.') })
    return () => { active = false }
  }, [revision])

  async function toggle(current: Extract<State, { kind: 'ready' }>) {
    setBusy(true)
    setError('')
    const { registration, publicKey } = current.device
    try {
      if (!current.status.enabled && await Notification.requestPermission() !== 'granted') {
        throw new Error('Allow notifications for Cradle in your browser or device settings.')
      }
      let subscription = await registration.pushManager.getSubscription()
      if (current.status.enabled) {
        if (subscription) {
          await updateSubscription('disable', subscription)
          setState({ ...current, status: { enabled: false, deliveryFailed: false } })
          await subscription.unsubscribe()
        } else setState({ ...current, status: { enabled: false, deliveryFailed: false } })
      } else {
        // A restored installation or a different operator must opt in with a fresh browser subscription.
        if (subscription) { await subscription.unsubscribe(); subscription = null }
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
        const { data: status } = await updateSubscription('enable', subscription)
        setState({ ...current, status })
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update device notifications.') }
    finally { setBusy(false) }
  }

  return <div className="cr-stack">
    <h2>Device notifications</h2>
    {state.kind === 'unavailable' && <p className="cr-muted">Device notifications need a browser that supports Web Push. On iPhone or iPad, open Cradle from your Home Screen.</p>}
    {state.kind === 'loading' && (error ? <button type="button" className="cr-button cr-button--quiet" onClick={() => { setError(''); setRevision(value => value + 1) }}>Retry device settings</button> : <p role="status">Reading device settings…</p>)}
    {state.kind === 'ready' && <>
      <p className="cr-muted">Device alerts open your Cradle inbox. Record details stay inside Cradle.</p>
      <button type="button" className="cr-button cr-button--quiet" disabled={busy} onClick={() => void toggle(state)}>
        {state.status.enabled ? 'Turn off device notifications' : 'Turn on device notifications'}
      </button>
      {state.status.deliveryFailed && <p className="cr-error" role="status">The browser push service did not confirm the last delivery. You can turn notifications off and back on to renew this device.</p>}
    </>}
    {error && <p className="cr-error" role="alert">{error}</p>}
  </div>
}
