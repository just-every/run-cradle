import { useState } from 'react'
import type { EntitySchema } from '../../../domains/records/contracts'
import { ViewSheet } from '../view-sheet'
import { ChartPicture } from './chart'
import type { DashboardConfiguration } from './configuration'
import type { DashboardSnapshot, Result } from './read-dashboard'

type Drill = (label: string, result: Result) => void
const groupPageSize = 12
const pivotPageSize = 8
const recordsPageSize = 30

function ResultValue({ result, label, drill }: { result: Result; label: string; drill: Drill }) {
  if (!result.value.available) return <span>{result.value.reason}</span>
  const value = result.value.value
  if (!result.records.length) return <span>{value}</span>
  return <button type="button" className="cr-dashboard-result" aria-label={`${label}, ${value}. View records`} onClick={() => drill(label, result)}>{value}</button>
}

function PageControl({ label, page, size, total, onChange }: { label: string; page: number; size: number; total: number; onChange(page: number): void }) {
  if (total <= size) return null
  const lastPage = Math.ceil(total / size) - 1
  return <div className="cr-actions">
    <button type="button" className="cr-button cr-button--quiet" disabled={page === 0} onClick={() => onChange(page - 1)}>Previous {label}</button>
    <span>{page * size + 1}–{Math.min((page + 1) * size, total)} of {total}</span>
    <button type="button" className="cr-button cr-button--quiet" disabled={page === lastPage} onClick={() => onChange(page + 1)}>Next {label}</button>
  </div>
}

function GroupedChart({ chart, type, drill }: { chart: DashboardSnapshot['chart']; type: DashboardConfiguration['chart']; drill: Drill }) {
  const [page, setPage] = useState(0)
  return <section className="cr-dashboard-card cr-stack" aria-labelledby="dashboard-chart-title">
    <h3 id="dashboard-chart-title">{type} chart</h3>
    {chart ? <>
      <ChartPicture type={type} groups={chart} />
      <dl className="cr-dashboard-groups">
        {chart.slice(page * groupPageSize, (page + 1) * groupPageSize).map(({ group, result }) => <div key={group.key}><dt>{group.label}</dt><dd><ResultValue result={result} label={group.label} drill={drill} /></dd></div>)}
      </dl>
      <PageControl label="groups" page={page} size={groupPageSize} total={chart.length} onChange={setPage} />
    </> : <p>A chart grouping value is restricted or unavailable.</p>}
  </section>
}

function PivotTable({ pivot, schema, config, drill }: { pivot: DashboardSnapshot['pivot']; schema: EntitySchema; config: DashboardConfiguration; drill: Drill }) {
  const [rowPage, setRowPage] = useState(0), [columnPage, setColumnPage] = useState(0)
  const columns = pivot?.columns.slice(columnPage * pivotPageSize, (columnPage + 1) * pivotPageSize) ?? []
  const field = (id: string) => schema.fields.find(item => item.id === id)?.label
  return <section className="cr-dashboard-card cr-stack" aria-labelledby="dashboard-pivot-title">
    <h3 id="dashboard-pivot-title">Pivot table</h3>
    {pivot && pivot.rows.length ? <>
      <div className="cr-dashboard-pivot" tabIndex={0} role="region" aria-label="Pivot results">
        <table className="cr-table">
          <caption className="sr-only">{field(config.pivotRows) ?? 'All records'}{config.pivotColumns && ` by ${field(config.pivotColumns)}`}</caption>
          <thead><tr><th scope="col">{field(config.pivotRows) ?? 'Group'}</th>{columns.map(column => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
          <tbody>{pivot.rows.slice(rowPage * pivotPageSize, (rowPage + 1) * pivotPageSize).map(row => <tr key={row.group.key}>
            <th scope="row">{row.group.label}</th>
            {columns.map(column => {
              const result = row.cells.get(column.key)
              return <td key={column.key}>{result ? <ResultValue result={result} label={`${row.group.label} / ${column.label}`} drill={drill} /> : '—'}</td>
            })}
          </tr>)}</tbody>
        </table>
      </div>
      <PageControl label="pivot rows" page={rowPage} size={pivotPageSize} total={pivot.rows.length} onChange={setRowPage} />
      <PageControl label="pivot columns" page={columnPage} size={pivotPageSize} total={pivot.columns.length} onChange={setColumnPage} />
    </> : <p>{pivot ? 'No matching records.' : 'A pivot grouping value is restricted or unavailable.'}</p>}
  </section>
}

export function DashboardResults({ snapshot, schema, config }: { snapshot: DashboardSnapshot; schema: EntitySchema; config: DashboardConfiguration }) {
  const [drill, setDrill] = useState<{ label: string; records: Result['records'] } | null>(null)
  const [page, setPage] = useState(0)
  const open: Drill = (label, result) => { setPage(0); setDrill({ label, records: result.records }) }
  const measure = schema.fields.find(field => field.id === config.measure)
  const label = measure ? `Total ${measure.label}` : 'Record count'
  const base = `/app/records/${schema.appId}/${schema.id}`
  return <>
    <section className="cr-dashboard-card cr-dashboard-kpi" aria-label={label}>
      <h3>{label}</h3>
      <ResultValue label={label} result={snapshot.total} drill={open} />
      <p>{snapshot.matches.toLocaleString()} matching {snapshot.matches === 1 ? 'record' : 'records'}</p>
    </section>
    <div className="cr-dashboard-split">
      <GroupedChart chart={snapshot.chart} type={config.chart} drill={open} />
      <PivotTable pivot={snapshot.pivot} schema={schema} config={config} drill={open} />
    </div>
    <ViewSheet wide open={!!drill} onClose={() => setDrill(null)} title={drill ? `Records for ${drill.label}` : 'Matching records'}>
      {drill && <>
        <p>{drill.records.length.toLocaleString()} {drill.records.length === 1 ? 'record' : 'records'} behind this result</p>
        <ul className="cr-dashboard-drill">{drill.records.slice(page * recordsPageSize, (page + 1) * recordsPageSize).map(record => <li key={record.id}><a href={`${base}/${record.id}`}>{record.label}</a></li>)}</ul>
        <PageControl label="records" page={page} size={recordsPageSize} total={drill.records.length} onChange={setPage} />
      </>}
    </ViewSheet>
  </>
}
