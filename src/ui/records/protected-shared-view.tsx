import { useState, type FormEvent } from 'react'
import type { SharedViewPage } from '../../domains/records/view-share/contracts'
import { SharedViewTable } from './shared-view-page'

type OpenView = { grant: string; page: SharedViewPage; firstPage: boolean }
const bearer = (grant: string) => ({ authorization: 'Bearer ' + grant })
const fetchPage = (path: string, grant: string, cursor?: string) =>
  fetch(path + '/data' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), {
    headers: bearer(grant), credentials: 'omit',
  })

export function ProtectedSharedView({ path }: { path: string }) {
  const [opened, setOpened] = useState<OpenView>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unavailable, setUnavailable] = useState(false)

  function handleFailure(response: Response, message: string) {
    if (response.status === 404) {
      setOpened(undefined)
      setUnavailable(true)
    } else if (response.status === 401) {
      setOpened(undefined)
      setError(message)
    } else {
      setError(response.status === 429 ? 'Too many requests. Try again later.' : message)
    }
  }

  async function run(task: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await task()
    } catch {
      setError('Could not reach Cradle. Try again.')
    } finally {
      setBusy(false)
    }
  }

  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    void run(async () => {
      const response = await fetch(path + '/unlock', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }), credentials: 'omit',
      })
      if (!response.ok) {
        handleFailure(response, response.status === 401 ? 'Incorrect password.' : 'This shared view could not be opened.')
        return
      }
      const { grant } = await response.json() as { grant: string }
      const records = await fetchPage(path, grant)
      if (!records.ok) {
        handleFailure(records, 'This shared view could not be opened.')
        return
      }
      setOpened({ grant, page: await records.json() as SharedViewPage, firstPage: true })
    })
  }

  if (unavailable) return <h1>This shared view is unavailable</h1>

  if (opened) {
    const { grant, page, firstPage } = opened
    function goTo(cursor?: string) {
      void run(async () => {
        let response = await fetchPage(path, grant, cursor)
        const stale = response.status === 409 && !!cursor
        if (stale) response = await fetchPage(path, grant)
        if (!response.ok) {
          handleFailure(response, response.status === 401 ? 'Enter the password again to continue.' : 'This page could not be opened.')
          return
        }
        setOpened({ grant, page: await response.json() as SharedViewPage, firstPage: !cursor || stale })
        if (stale) setError('Records changed. Showing the first page.')
      })
    }

    function download() {
      void run(async () => {
        const response = await fetch(path + '/csv', { headers: bearer(grant), credentials: 'omit' })
        if (!response.ok) {
          const body = await response.json() as { error?: { message?: string } }
          handleFailure(response, body.error?.message ?? 'The CSV could not be downloaded.')
          return
        }
        const url = URL.createObjectURL(await response.blob())
        const link = document.createElement('a')
        link.href = url
        link.download = 'shared-view.csv'
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      })
    }

    return <>
      <SharedViewTable path={path} page={page} firstPage={firstPage} protectedActions={{ busy, goTo, download }} />
      {error && <p className="cr-error" role="alert">{error}</p>}
    </>
  }

  return <form className="cr-stack cr-shared-password" method="post" action={path + '/unlock'} onSubmit={unlock}>
    <h1>Open shared view</h1>
    <label className="cr-field">Password<input type="password" name="password" required maxLength={256} autoComplete="current-password" /></label>
    {error && <p className="cr-error" role="alert">{error}</p>}
    <div><button className="cr-button" type="submit" disabled={busy}>{busy ? 'Opening…' : 'Open view'}</button></div>
  </form>
}
