import { Fragment } from 'react'
import type { EntitySchema, Filter, RecordDetail } from '../../../domains/records/contracts'
import { IncomingRelations } from '../base-import/incoming-relations'
import { filterWords } from '../filter-editor'
import { recordLabel } from '../record-label'
import { summaryMethods } from '../view-presentation-editor'
import { PrintCell, PrintFields } from './print-fields'
import type { PrintView } from './read-print-view'

export function RecordPrintContent({ schema, detail }: { schema: EntitySchema; detail: RecordDetail }) {
  const fields = schema.fields.filter(field => detail.record.fields[field.id]?.state !== 'redacted')
  return <>
    <header><p>{schema.label}</p><h1>{recordLabel(detail.record, schema)}</h1></header>
    <PrintFields fields={fields} row={detail.record} />
    <IncomingRelations relations={detail.incomingRelations} appId={schema.appId} />
  </>
}

function PrintedFilter({ filter, schema }: { filter: Filter; schema: EntitySchema }) {
  if (filter.kind !== 'condition') {
    if (!filter.conditions.length) return filter.kind === 'all' ? 'All records' : 'No records'
    return <>({filter.conditions.map((condition, index) => <Fragment key={index}>
      {index > 0 && (filter.kind === 'all' ? ' and ' : ' or ')}
      <PrintedFilter filter={condition} schema={schema} />
    </Fragment>)})</>
  }
  const field = schema.fields.find(item => item.id === filter.fieldId)
  if (!field) return null
  const values = filter.op === 'in' && Array.isArray(filter.value) ? filter.value : [filter.value ?? null]
  return <>{field.label} {filterWords[filter.op]}{!['empty', 'not_empty'].includes(filter.op) && (filter.op === 'next_days'
    ? <> {String(filter.value)}</>
    : values.map((value, index) => {
      if (value && typeof value === 'object' && ('fileId' in value || 'reference' in value)) return null
      return <Fragment key={index}>{index ? ', ' : ' '}
        <PrintCell field={field} appId={schema.appId} cell={{ state: 'value', value }} />
      </Fragment>
    }))}</>
}

export function ViewPrintContent({ snapshot }: { snapshot: PrintView }) {
  const { schema, view, groups, groupBy, total, summaries } = snapshot
  const schemaFields = new Map(schema.fields.map(field => [field.id, field]))
  const fields = [...new Set(view.fields)].map(id => schemaFields.get(id)!)
  return <>
    <header>
      <p>{schema.label}</p>
      <h1>{view.name}</h1>
      <p><strong>Saved filters</strong> · <PrintedFilter filter={view.filter} schema={schema} /></p>
    </header>
    <section className="cr-print-summary">
      <h2>Summary bar</h2>
      <p>{total} matching {total === 1 ? 'record' : 'records'}</p>
      {summaries.length > 0 && <dl className="cr-print-fields">{summaries.map(({ field, aggregate, value }) => <div key={field.id}>
        <dt>{field.label} · {summaryMethods.find(([id]) => id === aggregate)?.[1]}</dt>
        <dd>{value.available ? <>{value.value}{value.note && <small className="cr-print-note">{value.note}</small>}</> : value.reason}</dd>
      </div>)}</dl>}
    </section>
    {[...groups].map(([key, rows]) => <section key={key}>
      {groupBy.length > 0 && <h2 className="cr-print-group">{groupBy.map((id, index) => {
        const field = schemaFields.get(id)!
        return <Fragment key={id}>
          {index > 0 && ' · '}{field.label} · <PrintCell field={field} cell={rows[0]?.fields[id]} appId={schema.appId} />
        </Fragment>
      })} · {rows.length} {rows.length === 1 ? 'record' : 'records'}</h2>}
      {rows.map(row => <PrintFields key={row.id} fields={fields} row={row} />)}
    </section>)}
    {total === 0 && <p>No matching records</p>}
  </>
}
