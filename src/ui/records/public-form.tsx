import './records.css'
import { useEffect, useRef, useState } from 'react'
import type { CellValue } from '../../contracts/primitives'
import { createUlid } from '../../core/shared/ids'
import { visibleFormFields, visibleFormValues } from '../../domains/records/form-logic'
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
  async function submit() {
    if (!ready || !challenge || sending.current) return
    sending.current = true
    responseId.current ||= createUlid()
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch(`${publicFormApi}/${token}`, {
        credentials: 'omit', method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ responseId: responseId.current, challenge, values: visibleFormValues(form, form.inputs, values) }),
      })
      if (response.ok) setSent(true)
      else {
        const body = await response.json() as { message: string }
        setMessage(body.message)
      }
    } catch { setMessage('The response could not be sent. Try again.') }
    finally {
      sending.current = false
      setBusy(false)
      setChallenge('')
      setWidget(current => current + 1)
    }
  }

  const visible = visibleFormFields(form, form.inputs, values)
  return <section className="cr-public-form cr-card">
    <h1>{form.title}</h1>
    {sent ? <p role="status">Thank you. Your response was received.</p> : <form className="cr-form" onSubmit={event => { event.preventDefault(); void submit() }}>
      <fieldset className="cr-form cr-form-fields" disabled={!ready || busy}>
        <legend className="sr-only">Response fields</legend>
        {visible.map((definition, index) => {
          const field = form.inputs.find(input => input.id === definition.fieldId)!
          return <div key={field.id}>
            {definition.section && definition.section !== visible[index - 1]?.section && <h2>{definition.section}</h2>}
            <FieldInput appId="" entityId="" field={{ ...field, label: definition.label, help: definition.help, required: definition.required }}
              value={values[field.id] ?? null}
              onChange={value => setValues(current => visibleFormValues(form, form.inputs, { ...current, [field.id]: value }))} />
          </div>
        })}
      </fieldset>
      <PublicFormTurnstile key={widget} siteKey={form.siteKey} onToken={setChallenge} />
      {message && <p className="cr-error" role="alert">{message}</p>}
      <div className="cr-actions"><button className="cr-button" disabled={!ready || !challenge || busy}>{busy ? 'Submitting…' : 'Submit'}</button></div>
    </form>}
  </section>
}
