import { useRef, useState } from 'react'
import type { EntitySchema } from '../../domains/records/contracts'
import type { CsvImportPreview, CsvMatchGroup } from '../../domains/records/csv-import-contracts'
import { CellDisplay } from './record-fields'
import './manual-import.css'

function MatchReview({ schema, headers, group }: { schema: EntitySchema; headers: string[]; group: CsvMatchGroup }) {
  const [open, setOpen] = useState(false)
  const { file, table, textVariants } = group
  return <div className="cr-import-comparison">
    {textVariants.length > 0 && <p>These entries use different forms of the same text in {textVariants.join(', ')}. {table.length > 0 && 'Existing records keep their spelling.'}</p>}
    <button type="button" className="cr-button cr-button--quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Hide comparison' : `Compare ${file.length} file ${file.length === 1 ? 'row' : 'rows'} · ${table.length} table ${table.length === 1 ? 'match' : 'matches'}`}
    </button>
    {open && <>
      {file.map(({ row, values }) => <div key={row}>
        <strong>File row {row}</strong>
        <dl>{values.map((raw, index) => <div key={headers[index]}>
          <dt>{headers[index]}</dt><dd>{raw || <span className="cr-muted">Blank</span>}</dd>
        </div>)}</dl>
      </div>)}
      {table.map((values, index) => <div key={index}>
        <strong>In table{table.length > 1 && ` · ${index + 1} of ${table.length}`}</strong>
        <dl>{Object.entries(values).map(([id, value]) => {
          const field = schema.fields.find(field => field.id === id)
          return <div key={id}><dt>{field?.label}</dt><dd><CellDisplay cell={{ state: 'value', value }} field={field} /></dd></div>
        })}</dl>
      </div>)}
    </>}
  </div>
}

export function ManualImportPreview({ schema, preview }: { schema: EntitySchema; preview: CsvImportPreview }) {
  const [offset, setOffset] = useState(0)
  const [rejectedOnly, setRejectedOnly] = useState(false)
  const region = useRef<HTMLDivElement>(null)
  const total = preview.rows.length + preview.errors.length
  const groups = new Map<number, CsvMatchGroup>()
  for (const group of preview.matchReview?.groups ?? []) for (const { row } of group.file) groups.set(row, group)
  const pageSize = 50
  function changePage(start: number) {
    setOffset(start)
    region.current?.focus()
    region.current?.scrollIntoView({ block: 'start' })
  }
  const rows = [
    ...(rejectedOnly ? [] : preview.rows).map(row => ({ ...row, message: null, problems: undefined })),
    ...preview.errors.map(error => ({ ...error, operation: 'rejected', values: {}, before:undefined, message: error.message, problems: error.problems })),
  ].sort((left, right) => left.row - right.row)
  const operation = { create: 'Create', update: 'Update', unchanged: 'Unchanged', rejected: 'Rejected' }
  return <>
    {total > pageSize && preview.errors.length > 0 && preview.rows.length > 0 && <div className="cr-actions">
      <button type="button" className="cr-button cr-button--quiet" onClick={() => { setRejectedOnly(!rejectedOnly); setOffset(0) }}>
        {rejectedOnly ? `Show all rows (${total})` : `Review rejected rows (${preview.rejected})`}
      </button>
      {rejectedOnly && <span role="status">Showing only rejected rows. Import still applies all valid rows.</span>}
    </div>}
    <div ref={region} className="cr-table-wrap cr-import-preview" role="region" tabIndex={0} aria-label="CSV import changes"><table className="cr-table">
      <thead><tr><th>Source row</th><th>Record</th><th>Change</th><th>Values or reason</th></tr></thead>
      <tbody>{rows.slice(offset, offset + pageSize).map(row => <tr key={row.row}>
        <td data-label="Source row">{row.row}</td><td data-label="Record">{row.label}</td><td data-label="Change">{operation[row.operation as keyof typeof operation]}</td>
        <td data-label="Values or reason"><div>{row.message ? <ul className="cr-error">{(row.problems ?? [row.message]).map((problem, index) => <li key={index}>{problem}</li>)}</ul> : Object.entries(row.values).map(([id, value]) => {
          const field = schema.fields.find(field => field.id === id)
          return <p key={id}>{field?.label}: {row.before&&id in row.before&&<><CellDisplay cell={{state:'value',value:row.before[id]!}} field={field} appId={schema.appId} /> → </>}<CellDisplay cell={{ state: 'value', value }} field={field} appId={schema.appId} /></p>
        })}</div>
          {preview.matchReview && groups.has(row.row) &&
            <MatchReview schema={schema} headers={preview.matchReview.headers} group={groups.get(row.row)!} />}
        </td>
      </tr>)}</tbody>
    </table></div>
    <div className="cr-actions"><span>Showing {Math.min(offset + 1, rows.length)}–{Math.min(offset + pageSize, rows.length)} of {rows.length} {rejectedOnly ? 'rejected rows' : 'rows'}</span>
      {offset > 0 && <button type="button" className="cr-button cr-button--quiet" onClick={() => changePage(0)}>First changes</button>}
      {offset > pageSize && <button type="button" className="cr-button cr-button--quiet" onClick={() => changePage(offset - pageSize)}>Previous changes</button>}
      {offset + pageSize < rows.length && <button type="button" className="cr-button cr-button--quiet" onClick={() => changePage(offset + pageSize)}>Next changes</button>}
    </div>
  </>
}
