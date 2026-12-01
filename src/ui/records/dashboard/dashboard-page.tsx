import { useEffect, useState, type ReactNode } from 'react'
import { useDocumentSession } from '../../../core/app/document-context'
import type { EntitySchema, Field } from '../../../domains/records/contracts'
import { useResource } from '../../shared/api'
import { ResourceState } from '../../shared/presentation'
import { FilterEditor } from '../filter-editor'
import { ViewBar, type ViewPill } from '../view-bar'
import { summaryNumeric } from '../../../domains/records/view-summary-values'
import { chartTypes, defaultConfiguration, groupingFields, restoreConfiguration, scatterField, type DashboardConfiguration } from './configuration'
import { readDashboard, type DashboardSnapshot } from './read-dashboard'
import { DashboardResults } from './results'
import './dashboard.css'

type Calculation = { config: DashboardConfiguration; save: boolean }
type Outcome = { status: 'loading' } | { status: 'failed'; message: string } | { status: 'ready'; snapshot: DashboardSnapshot; storageError: boolean }

function GroupSelect({ label, fields, value, onChange }: { label: string; fields: Field[]; value: string; onChange(id: string): void }) {
  return <label className="cr-field">{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">All records</option>
    {fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
  </select></label>
}

export function DashboardPage({ schema, heading, pills }: { schema: EntitySchema; heading: ReactNode; pills: ViewPill[] }) {
  const principal = useDocumentSession()?.operator.id
  const key = principal ? `cradle.dashboard.v1.${principal}.${schema.appId}.${schema.id}` : null
  const { resource, refresh } = useResource<EntitySchema>(`/api/v1/apps/${schema.appId}/entities/${schema.id}?access=read`)
  const [revoked, setRevoked] = useState(false)
  useEffect(() => {
    const revoke = () => setRevoked(true)
    document.addEventListener('cradle:session-revoked', revoke)
    return () => document.removeEventListener('cradle:session-revoked', revoke)
  }, [])
  return <>
    <header className="cr-page-header">{heading}</header>
    <ViewBar pills={pills} />
    <section className="cr-card cr-dashboard cr-stack" aria-labelledby="dashboard-title">
      <h2 id="dashboard-title">{schema.label} dashboard</h2>
      {revoked ? <p role="status">Sign in again to view this dashboard.</p> : <ResourceState resource={resource} operation="Dashboard fields" retry={refresh}>{readable =>
        <DashboardEditor key={JSON.stringify([key, readable.version, readable.fields.map(field => field.id)])} schema={readable} storageKey={key} />
      }</ResourceState>}
    </section>
  </>
}

function DashboardEditor({ schema, storageKey }: { schema: EntitySchema; storageKey: string | null }) {
  const [draft, setDraft] = useState(() => defaultConfiguration(schema))
  const [calculation, setCalculation] = useState<Calculation | null>(null)
  const [outcome, setOutcome] = useState<Outcome>({ status: 'loading' })
  const groups = groupingFields(schema), continuous = groups.filter(scatterField)
  const numeric = schema.fields.filter(summaryNumeric)
  const start = (config: DashboardConfiguration, save: boolean) => {
    setOutcome({ status: 'loading' })
    setCalculation({ config, save })
  }

  useEffect(() => {
    const restored = storageKey && restoreConfiguration(storageKey, schema)
    const config = restored || defaultConfiguration(schema)
    setDraft(config)
    start(config, false)
  }, [schema, storageKey])

  useEffect(() => {
    if (!calculation) return
    const abort = new AbortController()
    readDashboard(schema, calculation.config, abort.signal).then(snapshot => {
      if (abort.signal.aborted) return
      let storageError = false
      if (calculation.save && storageKey) {
        try { localStorage.setItem(storageKey, JSON.stringify(calculation.config)) }
        catch { storageError = true }
      }
      setOutcome({ status: 'ready', snapshot, storageError })
    }, (error: unknown) => {
      if (abort.signal.aborted) return
      setOutcome({ status: 'failed', message: error instanceof Error ? error.message : 'Unable to calculate the dashboard.' })
    })
    return () => abort.abort()
  }, [schema, calculation, storageKey])

  useEffect(() => {
    if (!calculation) return
    const refresh = () => start(calculation.config, false)
    window.addEventListener('records-changed', refresh)
    window.addEventListener('cradle-session-changed', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('records-changed', refresh)
      window.removeEventListener('cradle-session-changed', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [calculation])

  const chartGroup = (chart: DashboardConfiguration['chart']) => chart === 'Scatter' && !continuous.some(field => field.id === draft.chartGroup)
    ? continuous[0]?.id ?? ''
    : draft.chartGroup
  return <>
    <form className="cr-dashboard-config cr-stack" onSubmit={event => { event.preventDefault(); start(draft, true) }}>
      <div className="cr-dashboard-controls">
        <label className="cr-field">Measure<select value={draft.measure} onChange={event => setDraft({ ...draft, measure: event.target.value })}>
          <option value="">Count records</option>
          {numeric.map(field => <option key={field.id} value={field.id}>Sum {field.label}</option>)}
        </select></label>
        <label className="cr-field">Chart type<select value={draft.chart} onChange={event => {
          const chart = event.target.value as DashboardConfiguration['chart']
          setDraft({ ...draft, chart, chartGroup: chartGroup(chart) })
        }}>
          {chartTypes.map(chart => <option key={chart} disabled={chart === 'Scatter' && !continuous.length}>{chart}</option>)}
        </select></label>
        {draft.chart === 'Scatter'
          ? <label className="cr-field">Chart grouping<select value={draft.chartGroup} required onChange={event => setDraft({ ...draft, chartGroup: event.target.value })}>{continuous.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></label>
          : <GroupSelect label="Chart grouping" fields={groups} value={draft.chartGroup} onChange={chartGroup => setDraft({ ...draft, chartGroup })} />}
        <GroupSelect label="Pivot rows" fields={groups} value={draft.pivotRows} onChange={pivotRows => setDraft({ ...draft, pivotRows })} />
        <GroupSelect label="Pivot columns" fields={groups} value={draft.pivotColumns} onChange={pivotColumns => setDraft({ ...draft, pivotColumns })} />
      </div>
      <details className="cr-dashboard-filters">
        <summary>Filters{draft.filter.kind !== 'condition' && draft.filter.conditions.length ? ` (${draft.filter.conditions.length})` : ''}</summary>
        <FilterEditor schema={schema} filter={draft.filter} onChange={filter => setDraft({ ...draft, filter })} />
      </details>
      <div className="cr-actions">
        <button className="cr-button" disabled={!calculation}>Apply dashboard</button>
        {storageKey && <span className="cr-dashboard-hint">Settings are saved in this browser.</span>}
      </div>
    </form>
    {outcome.status === 'loading' && <p role="status">Calculating dashboard…</p>}
    {outcome.status === 'failed' && <p className="cr-notice" role="alert">{outcome.message}</p>}
    {outcome.status === 'ready' && calculation && <>
      {outcome.storageError && <p role="status">Browser storage is unavailable. Dashboard settings could not be saved.</p>}
      <DashboardResults snapshot={outcome.snapshot} schema={schema} config={calculation.config} />
    </>}
  </>
}
