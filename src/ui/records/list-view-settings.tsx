import { useState } from 'react'
import type { Page } from '../../contracts/primitives'
import type { EntitySchema, Field, Filter, ListLevel, Sort } from '../../domains/records/contracts'
import { maxListChildLevels } from '../../domains/records/list-view-schema'
import { useResource } from '../shared/api'
import { ResourceState } from '../shared/presentation'
import { FilterEditor } from './filter-editor'
import { primaryRecordField } from './record-label'

export const emptyListFilter: Filter = { kind: 'all', conditions: [] }

type LevelQuery = { fields: string[]; filter: Filter; sort: Sort[] }

function ListLevelQuery({ schema, value, onChange }: { schema: EntitySchema; value: LevelQuery; onChange: (value: LevelQuery) => void }) {
  const unsorted = schema.fields.find(field => !value.sort.some(item => item.fieldId === field.id))
  return <div className="cr-stack">
    <fieldset>
      <legend>Visible fields</legend>
      {schema.fields.map(field => <label key={field.id} className="cr-choice">
        <input type="checkbox" checked={value.fields.includes(field.id)} onChange={event => onChange({
          ...value, fields: event.target.checked ? [...value.fields, field.id] : value.fields.filter(id => id !== field.id),
        })} />{field.label}
      </label>)}
    </fieldset>
    <details><summary>Filter records</summary><FilterEditor schema={schema} filter={value.filter} onChange={filter => onChange({ ...value, filter })} /></details>
    <div className="cr-stack">
      {value.sort.map((sort, index) => <div key={index} className="cr-toolbar">
        <label className="cr-field">Sort field<select value={sort.fieldId} onChange={event => onChange({
          ...value, sort: value.sort.map((item, i) => i === index ? { ...item, fieldId: event.target.value } : item),
        })}>{schema.fields.filter(field => field.id === sort.fieldId || !value.sort.some(item => item.fieldId === field.id)).map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></label>
        <label className="cr-field">Sort direction<select value={sort.direction} onChange={event => onChange({
          ...value, sort: value.sort.map((item, i) => i === index ? { ...item, direction: event.target.value === 'desc' ? 'desc' : 'asc' } : item),
        })}><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
        <button type="button" className="cr-button cr-button--quiet" onClick={() => onChange({ ...value, sort: value.sort.filter((_, i) => i !== index) })}>Remove sort</button>
      </div>)}
      {value.sort.length < 10 && unsorted && <div><button type="button" className="cr-button cr-button--quiet" onClick={() => onChange({
        ...value, sort: [...value.sort, { fieldId: unsorted.id, direction: 'asc' }],
      })}>Add sort</button></div>}
    </div>
  </div>
}

function childLinks(tables: EntitySchema[], appId: string, parent: string, used: string[]) {
  return tables.flatMap(table => used.includes(table.id) ? [] : table.fields
    .filter(field => field.type === 'relation' && field.relation?.ownerAppId === appId && field.relation.entityId === parent && field.relation.cardinality === 'one')
    .map(field => ({ table, field })))
}

function newLevel(table: EntitySchema, link: Field): ListLevel {
  const title = primaryRecordField(table) ?? table.fields[0]!
  return { entityId: table.id, parentFieldId: link.id, titleFieldId: title.id, fields: table.fields.filter(field => field.id !== link.id).map(field => field.id), filter: emptyListFilter, sort: [] }
}

export function ListViewSettings({ root, levels, onChange, rootQuery, onRootChange }: {
  root: EntitySchema; levels: ListLevel[]; onChange: (levels: ListLevel[]) => void
  rootQuery: LevelQuery; onRootChange: (query: LevelQuery) => void
}) {
  const entities = useResource<Page<EntitySchema>>(`/api/v1/apps/${root.appId}/entities`)
  const [adding, setAdding] = useState(false)
  return <div className="cr-stack cr-list-settings">
    <fieldset><legend>Top level · {root.label}</legend><ListLevelQuery schema={root} value={rootQuery} onChange={onRootChange} /></fieldset>
    <ResourceState resource={entities.resource} operation="linked tables" retry={entities.refresh}>{({ items }) => {
      const hierarchy = levels[0]?.entityId === root.id ? levels[0] : null
      const options = hierarchy
        ? childLinks([root], root.appId, root.id, []).filter(({ field }) => field.id === hierarchy.parentFieldId)
        : childLinks(items, root.appId, levels.at(-1)?.entityId ?? root.id, levels.length ? [root.id, ...levels.map(level => level.entityId)] : [])
      return <>
        {levels.map((level, index) => {
          const schema = items.find(item => item.id === level.entityId)
          if (!schema) return null
          const link = schema.fields.find(field => field.id === level.parentFieldId)
          const update = (next: ListLevel) => onChange(levels.map((item, i) => i === index ? next : item))
          return <fieldset key={`${index}:${level.entityId}`}>
            <legend>Level {index + 2} · {schema.label}</legend>
            <div className="cr-stack">
              <p className="cr-muted">Linked through {link?.label}</p>
              <label className="cr-field">Record title<select value={level.titleFieldId} onChange={event => update({ ...level, titleFieldId: event.target.value })}>
                {schema.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
              </select></label>
              <ListLevelQuery schema={schema} value={level} onChange={query => update({ ...level, ...query })} />
              <div><button type="button" className="cr-button cr-button--quiet" onClick={() => { onChange(levels.slice(0, index)); setAdding(false) }}>Remove {schema.label} level</button></div>
            </div>
          </fieldset>
        })}
        {levels.length < maxListChildLevels && (options.length ? adding ? <label className="cr-field">Child table and parent link
          <select value="" onChange={event => {
            const option = options.find(({ field }) => field.id === event.target.value)
            if (option) {
              const level = newLevel(option.table, option.field)
              const count = !levels.length && option.table.id === root.id ? maxListChildLevels : 1
              onChange([...levels, ...Array.from({ length: count }, () => level)])
              setAdding(false)
            }
          }}>
            <option value="">Choose a linked table</option>
            {options.map(({ table, field }) => <option key={field.id} value={field.id}>{table.label} via {field.label}</option>)}
          </select>
        </label> : <div><button type="button" className="cr-button cr-button--quiet" onClick={() => setAdding(true)}>Add child level</button></div> : !levels.length && <p>Add a single linked-record field that points to {root.label}.</p>)}
      </>
    }}</ResourceState>
  </div>
}
