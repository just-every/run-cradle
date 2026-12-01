import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Ref } from '../../contracts/primitives'
import { useDocumentSession } from '../../core/app/document-context'
import type { EntitySchema, ListBranch, ListLevel, RecordRow, View } from '../../domains/records/contracts'
import { readApi, RequestFailure, type Resource } from '../shared/api'
import { CommandFeedback, ResourceState } from '../shared/presentation'
import { ListCell, listRecordsChanged, MoveListRecord, useListPatch, type ListDrag } from './list-record-actions'
import { RecordEditor } from './record-editor'
import { recordLabel } from './record-label'
import { useViewColor } from './view-formatting'
import './record-list.css'

type Outline = {
  view: View
  evaluatedAt: string
  expanded: Set<string>
  toggle: (key: string) => void
  drag: RefObject<ListDrag | null>
  move: (item: ListDrag, destination: string[], parent?: Ref) => void
}

function storedExpansion(key: string | null) {
  try {
    const value: unknown = key ? JSON.parse(localStorage.getItem(key) ?? '[]') : []
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
  } catch { return new Set<string>() }
}

export function RecordList({ view, schema, rows, evaluatedAt }: { view: View; schema: EntitySchema; rows: RecordRow[]; evaluatedAt: string }) {
  const session = useDocumentSession()
  const storageKey = session ? `cradle-list:${session.workspace.id}:${session.operator.id}:${view.appId}:${view.id}` : null
  const [expanded, setExpanded] = useState<Set<string>>(() => storedExpansion(storageKey))
  const drag = useRef<ListDrag | null>(null)
  const command = useListPatch(`list-drop:${view.id}`, () => {})
  const outline: Outline = {
    view, evaluatedAt, expanded, drag,
    toggle(key) {
      const next = new Set(expanded)
      if (!next.delete(key)) next.add(key)
      setExpanded(next)
      try { if (storageKey) localStorage.setItem(storageKey, JSON.stringify([...next])) } catch { /* Device storage is optional. */ }
    },
    move(item, destination, parent) {
      drag.current = null
      if (command.busy) return
      if (item.source) void command.move(item.row, view.id, item.source, destination)
      else if (parent) void command.patch(item.row, item.parentFieldId, parent)
    },
  }
  return <>
    <CommandFeedback {...command} />
    <ul role="list" className="cr-list-outline" aria-label={schema.label}>
      {rows.map((row, index) => <OutlineRow key={row.id} row={row} previous={rows[index - 1]} schema={schema} outline={outline} ancestors={[]} />)}
    </ul>
  </>
}

function OutlineRow({ row, previous, schema, outline, ancestors, parent, canMove }: {
  row: RecordRow; previous?: RecordRow; schema: EntitySchema; outline: Outline; ancestors: string[]; parent?: Ref; canMove?: boolean
}) {
  const [moving, setMoving] = useState(false)
  const levels = outline.view.listLevels ?? []
  const depth = ancestors.length
  const color = useViewColor(schema.fields)
  const level = levels[depth - 1]
  const child = levels[depth]
  const titleId = level?.titleFieldId ?? outline.view.layout.titleFieldId
  const visible = level?.fields ?? outline.view.fields
  const title = recordLabel(row, { ...schema, primaryFieldId: titleId })
  const titleField = schema.fields.find(field => field.id === titleId)
  const hierarchy = levels[0]?.entityId === outline.view.entityId ? levels[0] : undefined
  const parentFieldId = hierarchy?.parentFieldId ?? level?.parentFieldId
  const parentField = schema.fields.find(field => !field.readOnly && field.id === parentFieldId)
  const canPatch = row.allowedActions.some(action => action.action === 'record.patch' && action.enabled)
  const path = [...ancestors, row.id], key = path.join('/')
  const isExpanded = !!child && outline.expanded.has(key)
  const item = canPatch && parentField && (canMove || hierarchy && depth === 0) ? { row, parentFieldId: parentField.id, parent, source: hierarchy ? path : undefined } : null
  function draggedChild() {
    const item = outline.drag.current
    return item && item.row.ref.entityId === child?.entityId &&
      item.parentFieldId === child.parentFieldId && item.parent?.recordId !== row.id && !path.includes(item.row.id) ? item : null
  }
  return <li>
    <div className="cr-list-row" data-view-color={depth === 0 ? color(row) : undefined} onDragOver={event => {
      if (draggedChild()) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }
    }} onDrop={event => {
      const item = draggedChild()
      if (item && event.dataTransfer.getData('application/x-cradle-list-record') === item.row.id) {
        event.preventDefault()
        event.stopPropagation()
        outline.move(item, path, row.ref)
      }
    }}>
      <div className="cr-list-row-heading">
        {child && <button type="button" className="cr-button cr-button--quiet cr-list-expand" aria-expanded={isExpanded}
          aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${title}`} onClick={() => outline.toggle(key)}>{isExpanded ? '▾' : '▸'}</button>}
        {titleField && <ListCell row={row} schema={schema} field={titleField} color={depth === 0 ? color(row, titleId) : undefined} editable={canPatch && !titleField.readOnly && titleId !== parentFieldId}>
          <a className="cr-link cr-list-title" href={`/app/records/${schema.appId}/${schema.id}/${row.id}`}>{title}</a>
        </ListCell>}
      </div>
      {visible.some(id => id !== titleId) && <dl className="cr-list-fields">
        {visible.filter(id => id !== titleId).map(id => {
          const field = schema.fields.find(item => item.id === id)
          return field && <div key={id} data-view-color={depth === 0 ? color(row, id) : undefined}><dt>{field.label}</dt><dd>
            <ListCell row={row} schema={schema} field={field} editable={canPatch && !field.readOnly && id !== parentFieldId} />
          </dd></div>
        })}
      </dl>}
      {item && <div className="cr-actions">
        <button type="button" className="cr-button cr-button--quiet" draggable onDragStart={event => {
          outline.drag.current = item
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('application/x-cradle-list-record', row.id)
        }} onDragEnd={() => { outline.drag.current = null }} onClick={() => setMoving(value => !value)}>Move {title}</button>
      </div>}
      {item && parentField && moving && (hierarchy ? <div className="cr-actions">
        <button type="button" className="cr-button cr-button--quiet" disabled={!previous || !child} onClick={() => { setMoving(false); outline.move(item, [...ancestors, previous!.id]) }}>Indent {title}</button>
        <button type="button" className="cr-button cr-button--quiet" disabled={!depth || (depth === 1 && parentField.required)} onClick={() => { setMoving(false); outline.move(item, ancestors.slice(0, -1)) }}>Outdent {title}</button>
      </div> : <MoveListRecord row={row} field={parentField} onClose={() => setMoving(false)} />)}
    </div>
    {child && isExpanded && <OutlineBranch outline={outline} parent={row.ref} level={child} path={key} />}
  </li>
}

function OutlineBranch({ outline, parent, level, path }: { outline: Outline; parent: Ref; level: ListLevel; path: string }) {
  const [creating, setCreating] = useState(false)
  const [page, setPage] = useState<{ cursor?: string; evaluatedAt: string }>({ evaluatedAt: '' })
  const [attempt, setAttempt] = useState(0)
  const [resource, setResource] = useState<Resource<ListBranch>>({ state: 'loading', data: null })
  const cursor = page.evaluatedAt === outline.evaluatedAt ? page.cursor : undefined
  const url = `/api/v1/views/${outline.view.id}/list-branch`
  const body = JSON.stringify({ path: path.split('/'), cursor })
  useEffect(() => {
    const abort = new AbortController()
    void readApi<ListBranch>(url, { method: 'POST', body }, abort.signal).then(({ data }) => {
      if (!abort.signal.aborted) setResource({ state: 'ready', data })
    }, (error: RequestFailure) => {
      if (!abort.signal.aborted) setResource({ state: 'failed', data: null, error })
    })
    return () => abort.abort()
  }, [url, body, outline.evaluatedAt, attempt])
  function navigate(cursor?: string) {
    setResource({ state: 'loading', data: null })
    setPage({ cursor, evaluatedAt: outline.evaluatedAt })
    setAttempt(value => value + 1)
  }
  function created() { setCreating(false); listRecordsChanged() }
  return <div className="cr-list-branch">
    <ResourceState resource={resource} operation="child records" retry={() => navigate()}>{({ schema, records, canCreate, canMove }) => <>
      <div className="cr-actions cr-list-branch-controls">
        <span>{records.total.value}{records.total.kind === 'at_least' ? '+' : ''} · {schema.label}</span>
        {canCreate && <button type="button" className="cr-button cr-button--quiet" onClick={() => setCreating(value => !value)}>Add child</button>}
      </div>
      {creating && canCreate && <RecordEditor schema={schema} parentLink={{ fieldId: level.parentFieldId, ref: parent }} onSaved={created} onCancel={() => setCreating(false)} />}
      {records.items.length > 0 && <ul role="list" className="cr-list-outline" aria-label={schema.label}>
        {records.items.map((row, index) => <OutlineRow key={row.id} row={row} previous={records.items[index - 1]} schema={schema} outline={outline} ancestors={path.split('/')} parent={parent} canMove={canMove} />)}
      </ul>}
      <div className="cr-actions">
        {cursor && <button className="cr-button cr-button--quiet" onClick={() => navigate()}>First children</button>}
        {records.nextCursor && <button className="cr-button cr-button--quiet" onClick={() => navigate(records.nextCursor!)}>Next children</button>}
      </div>
    </>}</ResourceState>
  </div>
}
