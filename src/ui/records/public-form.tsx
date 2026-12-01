import './records.css'
import { useEffect, useRef, useState } from 'react'
import type { CellValue, Failure } from '../../contracts/primitives'
import { createUlid } from '../../core/shared/ids'
import { visibleFormFields, visibleFormValues } from '../../domains/records/form-logic'
import { emptyRuleValue } from '../../domains/records/validation-rules'
import { validateCell } from '../../domains/records/validators'
import { publicFormApi, type PublicForm } from '../../domains/records/public-forms/contracts'
import { FieldInput } from './record-fields'
import { PublicFormTurnstile } from './public-form-turnstile'
import './public-form.css'

function prefill(form: PublicForm, search: string) {
  const params = new URLSearchParams(search)
  const values: Record<string, CellValue> = {}
  for (const definition of form.fields) {
    const field = form.inputs.find(input => input.id === definition.fieldId)!
    if (field.type === 'boolean') values[field.id] = false
    const ids = params.getAll(`prefill_${field.id}`)
    const supplied = ids.length ? ids : form.fields.filter(f => f.label === definition.label).length === 1
      ? params.getAll(`prefill_${definition.label}`) : []
    if (!supplied.length) continue
    const value = field.type === 'multi_select' ? supplied : field.type === 'boolean'
      ? ({ true: true, false: false } as Record<string, boolean>)[supplied[0]!] : supplied[0]
    try { values[field.id] = validateCell(field, value) } catch { /* Leave invalid prefills for the submitter to correct. */ }
  }
  return visibleFormValues(form, form.inputs, values)
}

export function PublicFormResponse({ form, token }: { form: PublicForm; token: string }) {
  const [values, setValues] = useState<Record<string, CellValue>>({})
  const [ready, setReady] = useState(false)
  const [pageIndex, setPageIndex] = useState(0)
  const [verifying, setVerifying] = useState(false)
  const [challenge, setChallenge] = useState('')
  const [widget, setWidget] = useState(0)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [message, setMessage] = useState('')
  const sending = useRef(false)
  const responseId = useRef('')
  useEffect(() => {
    setValues(prefill(form, location.search))
    setReady(true)
  }, [form])
  const visible = visibleFormFields(form, form.inputs, values)
  const pages = [...new Set(visible.map(field => field.page ?? ''))]
  const currentPage = Math.min(pageIndex, pages.length - 1)
  const onPage = visible.filter(field => (field.page ?? '') === pages[currentPage])
  const lastPage = currentPage === pages.length - 1
  async function submit() {
    if (!ready || sending.current) return
    const missing = onPage.find(field => field.required && emptyRuleValue(values[field.fieldId]))
    if (missing) {
      setMessage(`${missing.label} is required.`)
      return
    }
    setMessage('')
    if (!lastPage) {
      setPageIndex(currentPage + 1)
      return
    }
    if (!verifying) {
      setVerifying(true)
      return
    }
    if (!challenge) return
    sending.current = true
    responseId.current ||= createUlid()
    setBusy(true)
    try {
      const response = await fetch(`${publicFormApi}/${token}`, {
        credentials: 'omit', method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ responseId: responseId.current, challenge, values: visibleFormValues(form, form.inputs, values) }),
      })
      if (response.ok) setSent(true)
      else {
        const body = await response.json() as Failure
        setMessage(body.error.message)
      }
    } catch { setMessage('The response could not be sent. Try again.') }
    finally {
      sending.current = false
      setBusy(false)
      setChallenge('')
      setWidget(current => current + 1)
    }
  }

  return <section className="cr-public-form cr-card">
    <h1>{form.title}</h1>
    {sent ? <p role="status">Thank you. Your response was received.</p> : <form className="cr-form" onSubmit={event => { event.preventDefault(); void submit() }}>
      {pages.length > 1 && <p role="status">Page {currentPage + 1} of {pages.length}{pages[currentPage] ? ` · ${pages[currentPage]}` : ''}</p>}
      <fieldset className="cr-form cr-form-fields" disabled={!ready || busy}>
        <legend className="sr-only">Response fields</legend>
        {onPage.map((definition, index) => {
          const field = form.inputs.find(input => input.id === definition.fieldId)!
          return <div key={field.id}>
            {definition.section && definition.section !== onPage[index - 1]?.section && <h2>{definition.section}</h2>}
            <FieldInput appId="" entityId="" field={{ ...field, label: definition.label, help: definition.help, required: definition.required }}
              value={values[field.id] ?? null}
              onChange={value => setValues(current => visibleFormValues(form, form.inputs, { ...current, [field.id]: value }))} />
          </div>
        })}
      </fieldset>
      {lastPage && verifying && <PublicFormTurnstile key={widget} siteKey={form.siteKey} onToken={setChallenge} />}
      {message && <p className="cr-error" role="alert">{message}</p>}
      <div className="cr-actions">
        {currentPage > 0 && <button type="button" className="cr-button cr-button--quiet" disabled={busy} onClick={() => {
          setPageIndex(currentPage - 1)
          setVerifying(false)
          setChallenge('')
          setMessage('')
        }}>Back</button>}
        <button className="cr-button" disabled={!ready || busy || (lastPage && verifying && !challenge)}>
          {busy ? 'Submitting…' : !lastPage ? 'Next' : verifying ? 'Submit' : 'Continue to Cloudflare verification'}
        </button>
      </div>
    </form>}
  </section>
}
