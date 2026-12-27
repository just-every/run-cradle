import { useEffect, useState, type ReactNode } from 'react'
import type { EntitySchema } from '../../domains/records/contracts'
import { sameCsvMapping, type CsvImportMapping, type CsvMappingChoice, type CsvSavedMapping } from '../../domains/records/csv-mapping-contracts'
import { readApi } from '../shared/api'

type Feedback = { action: 'use' | 'save'; text: string; error?: boolean }

export function ManualImportMappings({ schema, headers, selection, onUse, onReset, onBusyChange, canSave, children }: {
  schema: EntitySchema
  headers: string[]
  selection: CsvImportMapping
  onUse: (saved: CsvSavedMapping) => void
  onReset: () => void
  onBusyChange: (busy: boolean) => void
  canSave: boolean
  children: ReactNode
}) {
  const [choices, setChoices] = useState<CsvMappingChoice[]>([])
  const [selected, setSelected] = useState<CsvMappingChoice | CsvSavedMapping | null>(null)
  const [sourceName, setSourceName] = useState('')
  const [feedback, setFeedback] = useState<Feedback>()
  const identity = { appId: schema.appId, entityId: schema.id }
  const send = <T,>(input: object, signal?: AbortSignal) => readApi<T>('/api/v1/records/import-mappings', {
    method: 'POST', body: JSON.stringify({ ...identity, ...input }),
  }, signal)

  useEffect(() => {
    setChoices([]); setSelected(null); setSourceName(''); setFeedback(undefined)
    if (!headers.length) return
    const abort = new AbortController()
    send<{ mappings: CsvMappingChoice[] }>({ action: 'list' }, abort.signal).then(result => {
      if (!abort.signal.aborted) setChoices(result.data.mappings)
    }, cause => {
      if (!abort.signal.aborted) setFeedback({ action: 'use', error: true, text: cause instanceof Error ? cause.message : 'Saved mappings are unavailable.' })
    })
    return () => abort.abort()
  }, [schema.appId, schema.id, headers])

  function selectVersion(saved: CsvSavedMapping) {
    const { id, sourceName, version, updatedAt } = saved
    const choice = { id, sourceName, version, updatedAt, available: true }
    setSelected(saved); setSourceName(sourceName)
    setChoices(current => [...current.filter(item => item.id !== id), choice].sort((a, b) => a.sourceName.localeCompare(b.sourceName)))
  }

  async function useMapping(id: string) {
    const choice = choices.find(item => item.id === id) ?? null
    // A failed load must not leave a previous source's matching fields active.
    onReset()
    setSelected(choice); setSourceName(choice?.sourceName ?? ''); setFeedback(undefined)
    if (!choice) return
    if (!choice.available) {
      setFeedback({ action: 'use', error: true, text: choice.problem ?? 'Update this mapping to use the current fields.' })
      return
    }
    onBusyChange(true)
    try {
      const { data } = await send<CsvSavedMapping>({ action: 'use', sourceName: choice.sourceName, headers })
      onUse(data)
      selectVersion(data)
      setFeedback({ action: 'use', text: `Loaded ${data.sourceName}. Check the columns and matching fields.` })
    } catch (cause) {
      setFeedback({ action: 'use', error: true, text: cause instanceof Error ? cause.message : 'Could not use this mapping.' })
    } finally { onBusyChange(false) }
  }

  async function save() {
    onBusyChange(true); setFeedback(undefined)
    try {
      const existing = choices.find(choice => choice.sourceName === sourceName.trim())
      if (existing && selected?.id !== existing.id) throw new Error('Select the existing source mapping before updating it.')
      const { data } = await send<CsvSavedMapping>({ action: 'save', sourceName, ...selection, expectedVersion: existing?.version ?? null })
      selectVersion(data)
      setFeedback({ action: 'save', text: `Saved ${data.sourceName}.` })
    } catch (cause) {
      setFeedback({ action: 'save', error: true, text: cause instanceof Error ? cause.message : 'Could not save this mapping.' })
    } finally { onBusyChange(false) }
  }

  if (!headers.length) return null
  const changed = selected && 'mapping' in selected && !sameCsvMapping(selected, selection)
  const saveLabel = selected?.sourceName === sourceName.trim() ? 'Update saved mapping' : 'Save mapping'
  const notice = feedback && (!changed || feedback.error) &&
    <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'cr-error' : undefined}>{feedback.text}</p>
  return <>
    <label className="cr-field">Use saved mapping
      <select value={selected?.id ?? ''} onChange={event => void useMapping(event.target.value)}>
        <option value="">New mapping</option>
        {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.sourceName}{choice.available ? '' : ' — needs updating'}</option>)}
      </select>
    </label>
    {feedback?.action === 'use' && notice}
    {children}
    <fieldset className="cr-form-fields">
      <legend>Save for next time (optional)</legend>
      <p>Save these columns and matching fields together. After loading the next file, choose this name under Use saved mapping.</p>
      <label className="cr-field">Source name
        <input value={sourceName} maxLength={200} placeholder="Weekly stock counts" onChange={event => { setSourceName(event.target.value); setFeedback(undefined) }} />
      </label>
      <button type="button" className="cr-button cr-button--quiet" disabled={!sourceName.trim() || !canSave} onClick={() => void save()}>{saveLabel}</button>
      {changed && <p role="status" className="cr-notice">These changes apply to this import only. Choose <strong>{saveLabel}</strong> to keep them for next time.</p>}
      {feedback?.action === 'save' && notice}
    </fieldset>
  </>
}
