import { useState } from 'react'
import {
  accessPreviewPath, type AccessPreviewDraft, type AccessPreviewResult, type AccessPreviewRules,
} from '../../domains/authority/access-preview'
import { readApi, RequestFailure } from '../shared/api'
import { AccessPreviewRows, draftRows, type RowEditor } from './access-preview-rows'

const changeLabels = { gained: 'Gained', lost: 'Lost', retained: 'Retained' }
const rowLabels = { all: 'all records', none: 'no records', filtered: 'filtered records' }
type Props = { appId: string; entityId: string; target: string; details: AccessPreviewRules; reload: () => void }

export function AccessPreviewDraftForm(props: Props) {
  const [ruleId, setRuleId] = useState(props.details.rules[0]?.id ?? '')
  const rule = props.details.rules.find(rule => rule.id === ruleId)
  return <div className="cr-stack">
    <label className="cr-field">Read rule
      <select aria-label="Read rule" value={ruleId} onChange={event => setRuleId(event.target.value)}>
        {props.details.rules.map((rule, index) =>
          <option key={rule.id} value={rule.id}>{index + 1}. {rule.effect === 'allow' ? 'Allow' : 'Deny'} {rowLabels[rule.rowScope]}</option>,
        )}
        <option value="">Add a draft rule</option>
      </select>
    </label>
    <Draft key={ruleId} {...props} rule={rule} />
  </div>
}

function Draft({ appId, entityId, target, details, rule, reload }: Props & { rule?: AccessPreviewRules['rules'][number] }) {
  const [effect, setEffect] = useState<AccessPreviewDraft['effect']>(rule?.effect ?? 'allow')
  const [fields, setFields] = useState(rule?.readableFieldIds ?? details.fields.map(field => field.id))
  const [rowEditor, setRowEditor] = useState<RowEditor>({ mode: rule ? 'keep' : 'all', fieldId: '', op: 'eq', value: '' })
  const [result, setResult] = useState<AccessPreviewResult | null>(null)
  const [problem, setProblem] = useState<{ message: string; stale: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const field = details.fields.find(field => field.id === rowEditor.fieldId)
  const fieldLabels = new Map(details.fields.map(field => [field.id, field.label]))

  function clearResult() {
    setResult(null)
    setProblem(null)
  }

  async function preview(cursor?: string) {
    setBusy(true)
    setProblem(null)
    if (!cursor) setResult(null)
    try {
      const draft = { ruleId: rule?.id, effect, readableFieldIds: fields, rows: draftRows(rowEditor, field) }
      const { data } = await readApi<AccessPreviewResult>(accessPreviewPath, {
        method: 'POST', body: JSON.stringify({ appId, entityId, target, revision: details.revision, cursor, draft }),
      })
      setResult(previous => cursor && previous ? { ...data, rows: [...previous.rows, ...data.rows] } : data)
    } catch (error) {
      const stale = error instanceof RequestFailure && error.status === 409
      if (stale || (error instanceof RequestFailure && [401, 403, 404].includes(error.status))) setResult(null)
      setProblem({ message: (error as Error).message, stale })
    } finally {
      setBusy(false)
    }
  }

  return <form className="cr-form" onSubmit={event => { event.preventDefault(); void preview() }}>
    <fieldset className="cr-stack" disabled={busy}>
      <label className="cr-field">Effect
        <select aria-label="Effect" value={effect} onChange={event => { clearResult(); setEffect(event.target.value === 'deny' ? 'deny' : 'allow') }}>
          <option value="allow">Allow</option>
          <option value="deny">Deny</option>
        </select>
      </label>
      <AccessPreviewRows fields={details.fields} rule={rule} value={rowEditor} onChange={value => { clearResult(); setRowEditor(value) }} />
      <fieldset className="cr-stack">
        <legend>Fields in this rule</legend>
        {details.fields.map(field => <label className="cr-choice" key={field.id}>
          <input type="checkbox" checked={fields.includes(field.id)} onChange={event => {
            clearResult()
            setFields(event.target.checked ? [...fields, field.id] : fields.filter(id => id !== field.id))
          }} />{field.label}
        </label>)}
      </fieldset>
      <div className="cr-actions"><button className="cr-button" type="submit">Preview access changes</button></div>
    </fieldset>
    {busy && <p role="status">Comparing current and draft access…</p>}
    {problem && <div role="alert" className="cr-error">
      <p>{problem.message}</p>
      {problem.stale && <button type="button" className="cr-button cr-button--quiet" onClick={reload}>Reload current rule</button>}
    </div>}
    {result && <section className="cr-stack" aria-label="Access changes">
      <h3>Access changes</h3>
      <p role="status">{result.rows.length ? `${result.rows.length} changed ${result.rows.length === 1 ? 'record' : 'records'} shown.` : 'No records would change access.'} This draft is unsaved.</p>
      {(result.fields.retained.gained.length > 0 || result.fields.retained.lost.length > 0) && <dl>
        <dt>Field permissions gained</dt>
        <dd>{result.fields.retained.gained.map(id => fieldLabels.get(id)).join(', ') || 'None'}</dd>
        <dt>Field permissions lost</dt>
        <dd>{result.fields.retained.lost.map(id => fieldLabels.get(id)).join(', ') || 'None'}</dd>
      </dl>}
      {result.rows.length > 0 && <div className="cr-table-wrap" role="region" aria-label="Changed record access" tabIndex={0}>
        <table className="cr-table">
          <thead><tr><th>Record</th><th>Row access</th><th>Fields gained</th><th>Fields lost</th></tr></thead>
          <tbody>{result.rows.map(row => <tr key={row.id}>
            <th scope="row"><a className="cr-link" href={`/app/records/${appId}/${entityId}/${row.id}`} title={row.id}>{row.label || row.id}</a></th>
            <td>{changeLabels[row.change]}</td>
            <td>{result.fields[row.change].gained.map(id => fieldLabels.get(id)).join(', ') || 'None'}</td>
            <td>{result.fields[row.change].lost.map(id => fieldLabels.get(id)).join(', ') || 'None'}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {result.nextCursor && <div className="cr-actions">
        <button type="button" className="cr-button cr-button--quiet" disabled={busy || problem?.stale}
          onClick={() => void preview(result.nextCursor!)}>Show more changed records</button>
      </div>}
    </section>}
  </form>
}
