import { ListViewSettings, emptyListFilter } from './list-view-settings'
import { RecordList } from './record-list'
import { ViewShareSettings } from './view-share-settings'
import { SavedViewReportSettings } from './saved-view-reports'
import { ViewHistory } from './view-history'
import { TimelineSettings } from './timeline-settings'
import {ViewFormatting} from './view-formatting'
import {ViewPresentationEditor} from './view-presentation-editor'
import {SavedSummaryBar} from './saved-summary-bar'
import type {ViewSummaryChoice,ViewColorRule} from '../../domains/records/view-presentation'
import { ViewSummary } from './view-summary'
import { RecordBoard } from './record-board'
import { primaryRecordField } from './record-label'
import { useGridHistory } from './grid-history'
import { RecordsGrid } from './record-grid'
import { FindInView, type ViewMatch } from './find-in-view'
import { DateViews } from './date-views'
import { useEffect, useMemo, useState } from 'react'
import type { Page } from '../../contracts/primitives'
import type { EntitySchema, ListLevel, Query, RecordRow, TimelineZoom, View, ViewResult } from '../../domains/records/contracts'
import { RECORD_SCHEMA_ENTITY_ID, RECORD_VIEW_ENTITY_ID } from '../../domains/records/contracts'
import { useCommand, useResource } from '../shared/api'
import { LiveRecordsStatus, useLiveRecords } from './live-records'
import { CommandFeedback, Empty, ResourceState } from '../shared/presentation'
import { RecordGallery } from './record-gallery'
import { PrintActions } from './print/print-actions'

export function SaveRecordView({ schema, query, fields, initial, defaultDisplay = 'grid', defaultBoardFieldId, onSaved }: { schema: EntitySchema; query: Query; fields: string[]; initial?: View; defaultDisplay?: View['display']; defaultBoardFieldId?: string; onSaved: () => void }) {
  const [locked,setLocked]=useState(initial?.locked??false),[summaries,setSummaries]=useState<ViewSummaryChoice[]>(initial?.summaries??[]),[formatting,setFormatting]=useState<ViewColorRule[]>(initial?.formatting??[])
  const [listLevels, setListLevels] = useState<ListLevel[]>(initial?.listLevels ?? [])
  const [rootQuery, setRootQuery] = useState({ fields, filter: query.filter ?? emptyListFilter, sort: query.sort ?? [] })
  const [name, setName] = useState(initial?.name ?? '')
  const [display, setDisplay] = useState<View['display']>(initial?.display ?? defaultDisplay)
  const [titleField, setTitleField] = useState(initial?.layout.titleFieldId ?? primaryRecordField(schema)?.id ?? schema.fields[0]?.id ?? '')
  const [dateField, setDateField] = useState(initial?.layout.startFieldId ?? '')
  const [endField, setEndField] = useState(initial?.layout.endFieldId ?? '')
  const [dependencyField, setDependencyField] = useState(initial?.layout.dependencyFieldId ?? '')
  const [timelineZoom, setTimelineZoom] = useState<TimelineZoom>(initial?.timelineZoom ?? 'week')
  const [timelineGroups, setTimelineGroups] = useState(query.groupBy ?? [])
  const [boardField, setBoardField] = useState(initial?.layout.boardFieldId ?? defaultBoardFieldId ?? schema.fields.find(field => field.type === 'select' || field.type === 'person' || field.type === 'relation' && field.relation?.cardinality === 'one')?.id ?? '')
  const [coverField, setCoverField] = useState(initial ? initial.layout.coverFieldId ?? '' : schema.fields.find(field => field.type === 'attachment')?.id ?? '')
  const [coverFit, setCoverFit] = useState<'cover'|'contain'>(initial?.coverFit ?? 'cover')
  const [visibility, setVisibility] = useState<View['visibility']>(initial?.visibility ?? 'private')
  const command = useCommand<View>(`view:${schema.appId}:${schema.id}:${initial?.id ?? 'new'}`)
  useEffect(() => { if (command.result.state === 'committed') { window.dispatchEvent(new Event('record-views-changed')); onSaved() } }, [command.result.state])
  const list = display === 'list'
  const dated = ['calendar', 'timeline', 'agenda'].includes(display)
  return <form className="cr-card cr-form" onSubmit={e => { e.preventDefault(); void command.submit('/api/v1/commands/view.save', { ...(initial ? { id: initial.id } : {}), view: { appId: schema.appId, entityId: schema.id, name, display, fields: list ? rootQuery.fields : fields, locked, summaries, formatting, filter: list ? rootQuery.filter : query.filter ?? emptyListFilter, sort: list ? rootQuery.sort : query.sort ?? [], ...(list ? { listLevels } : {}), groupBy: list ? [] : display === 'timeline' ? timelineGroups : query.groupBy ?? [], ...(display === 'timeline' ? { timelineZoom } : {}), layout: { titleFieldId: titleField, ...(dated ? { startFieldId: dateField } : {}), ...((display === 'timeline' || display === 'calendar') && endField ? { endFieldId: endField } : {}), ...(display === 'board' ? { boardFieldId: boardField } : {}), ...(display === 'timeline' && dependencyField ? { dependencyFieldId: dependencyField } : {}), ...(['cards','board'].includes(display) && coverField ? { coverFieldId: coverField } : {}) }, ...(['cards','board'].includes(display) ? { coverFit } : {}), visibility, shipped: initial?.shipped ?? false } }, [{ ref: { appId: schema.appId, entityId: initial ? RECORD_VIEW_ENTITY_ID : RECORD_SCHEMA_ENTITY_ID, recordId: initial?.id ?? schema.id }, version: initial?.version ?? schema.version }]) }}><h2>{initial ? 'Edit this view' : 'Save this work view'}</h2><p>A view never grants additional record access.</p><div className="cr-field"><label htmlFor="view-name">Name</label><input id="view-name" value={name} onChange={e => setName(e.target.value)} required /></div><div className="cr-field"><label htmlFor="view-display">Display</label><select id="view-display" value={display} onChange={e => setDisplay(e.target.value as View['display'])}>{['grid', 'cards', 'board', 'list', 'calendar', 'timeline', 'agenda'].map(type => <option key={type} value={type}>{type === 'cards' ? 'Gallery' : type.charAt(0).toUpperCase() + type.slice(1)}</option>)}</select></div><div className="cr-field"><label htmlFor="view-title">Record title</label><select id="view-title" value={titleField} onChange={e => setTitleField(e.target.value)} required>{schema.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></div>{list && <ListViewSettings root={schema} levels={listLevels} onChange={setListLevels} rootQuery={rootQuery} onRootChange={setRootQuery} />}{dated && <div className="cr-field"><label htmlFor="view-date">Date</label><select id="view-date" value={dateField} onChange={e => setDateField(e.target.value)} required><option value="">Choose date field</option>{schema.fields.filter(field => field.type === 'date' || field.type === 'instant').map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></div>}{(display === 'timeline' || display === 'calendar') && <div className="cr-field"><label htmlFor="view-end-date">End date</label><select id="view-end-date" value={endField} onChange={event => setEndField(event.target.value)}><option value="">No end date</option>{schema.fields.filter(field => field.type === 'date' || field.type === 'instant').map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></div>}{display === 'timeline' && <TimelineSettings schema={schema} dependencyField={dependencyField} setDependencyField={setDependencyField} zoom={timelineZoom} setZoom={setTimelineZoom} groups={timelineGroups} setGroups={setTimelineGroups} />}{display === 'board' && <div className="cr-field"><label htmlFor="view-group">Columns</label><select id="view-group" value={boardField} onChange={e => setBoardField(e.target.value)} required><option value="">Choose a field</option>{schema.fields.filter(field => field.type === 'select' || field.type === 'person' || field.type === 'relation' && field.relation?.cardinality === 'one').map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></div>}{['cards','board'].includes(display) && <><div className="cr-field"><label htmlFor="view-gallery-cover">{display === 'board' ? 'Board cover' : 'Gallery cover'}</label><select id="view-gallery-cover" value={coverField} onChange={event => setCoverField(event.target.value)}><option value="">No cover</option>{schema.fields.filter(field => field.type === 'attachment').map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></div><div className="cr-field"><label htmlFor="view-gallery-fit">Image fit</label><select id="view-gallery-fit" value={coverFit} onChange={event => setCoverFit(event.target.value as 'cover'|'contain')}><option value="cover">Crop to fill</option><option value="contain">Fit whole image</option></select></div></>}<label className="cr-field">Who can use this view<select aria-label="Who can use this view" value={visibility} onChange={event => setVisibility(event.target.value as View['visibility'])}><option value="private">Only me</option><option value="app">People with application access</option></select></label><ViewPresentationEditor schema={schema} fields={list ? rootQuery.fields : fields} locked={locked} onLocked={setLocked} summaries={summaries} onSummaries={setSummaries} formatting={formatting} onFormatting={setFormatting} canLock={initial?.access?.canLock??true} /><CommandFeedback {...command} /><button className="cr-button" disabled={list && !listLevels.length || !['idle', 'failed'].includes(command.result.state)}>Save view</button></form>
}
export function SavedRecordViews({ schema, appId, entityId, selected, onSelection, onViews, findOpen, onFindOpenChange }: { schema: EntitySchema; appId: string; entityId: string; selected: View | null; onSelection: (selected: View | null) => void; onViews?(views: View[]): void; findOpen?: boolean; onFindOpenChange?(open: boolean): void }) {
  // Wait for this leaf's mount to settle before starting a read. In native
  // development React replays mount effects; no request should belong to
  // that temporary pass. Actual unmounts still cancel through useResource.
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])
  const views = useResource<Page<View>>(mounted ? `/api/v1/apps/${appId}/views` : null)
  useEffect(() => { window.addEventListener('record-views-changed', views.refresh); return () => window.removeEventListener('record-views-changed', views.refresh) }, [views.refresh])
  useEffect(() => { if (views.resource.state === 'ready') onViews?.(views.resource.data.items.filter(view => view.entityId === entityId)) }, [views.resource, entityId])
  return <ResourceState resource={views.resource} operation="saved views" retry={views.refresh}>{page => <>
    {!onViews && page.items.some(view => view.entityId === entityId) && <nav className="cr-tabs cr-saved-view-tabs" aria-label="Saved views">{page.items.filter(view => view.entityId === entityId).map(view => <button type="button" className="cr-tab" key={view.id} aria-pressed={selected?.id === view.id} onClick={() => onSelection(selected?.id === view.id ? null : view)}>{view.name}</button>)}</nav>}
    {selected && <><ViewSettings key={`settings-${selected.id}`} tableSchema={schema} view={selected} onChanged={() => { onSelection(null); views.refresh() }} />{schema.physicalRevision.startsWith('manual_') && <SavedViewReportSettings key={`reports-${selected.id}`} view={selected} />}<SavedViewResult key={selected.id} view={selected} schema={schema} findOpen={findOpen} onFindOpenChange={onFindOpenChange} /></>}
  </>}</ResourceState>
}
function SavedViewResult({ view, schema, findOpen, onFindOpenChange }: { view: View; schema: EntitySchema; findOpen?: boolean; onFindOpenChange?(open: boolean): void }) {
  const history = useGridHistory()
  const [revision, setRevision] = useState(0)
  const [match, setMatch] = useState<ViewMatch | null>(null)
  const [selection, setSelection] = useState<RecordRow[]>([])
  useEffect(() => { const refresh = () => setRevision(value => value + 1); window.addEventListener('records-changed', refresh); return () => window.removeEventListener('records-changed', refresh) }, [])
  const [cursor, setCursor] = useState<string | undefined>()
  const live = useLiveRecords<ViewResult>(`/api/v1/views/${view.id}/query`, { limit: 100, ...(cursor ? { cursor } : {}) }, `/api/v1/views/${view.id}/presence`, () => setCursor(undefined), revision)
  const result = live.resource.state === 'ready' ? live.resource.data : null
  const records = useMemo(() => result ? history.reconcile(result.records.items) : [], [history, result])
  const find = view.display === 'list' ? null : <FindInView open={findOpen} onOpenChange={onFindOpenChange} schema={schema} viewId={view.id} query={{ limit: 100, fields:[...new Set([...view.fields,...view.groupBy,...Object.values(view.layout)])] }} fields={view.fields} onMatch={value => { setMatch(value); if (value) setCursor(value.cursor) }} />
  const summary = result ? (result.view.summaries?.length || result.view.groupBy.length) ? <SavedSummaryBar schema={result.schema} view={result.view} revision={revision} /> : null : null
  if (!result) return <ViewFormatting rules={[]}>{find}{summary}<LiveRecordsStatus {...live} /><ResourceState resource={live.resource} operation="saved view" retry={live.refresh}>{() => null}</ResourceState></ViewFormatting>
  const printActions = <div className="cr-actions"><PrintActions source={{ kind: 'view', viewId: view.id }} /></div>
  if (!result.records.items.length && !['calendar','timeline'].includes(view.display)) return <ViewFormatting rules={result.view.formatting??[]}>{find}{summary}<LiveRecordsStatus {...live} />{printActions}<Empty headingLevel={2} title="No matching records">This view currently selects no records you can access.</Empty></ViewFormatting>

  return <ViewFormatting rules={result.view.formatting??[]}>{find}{summary}<LiveRecordsStatus {...live} /><section className="cr-section cr-saved-view-result"><header className="cr-section-title"><h2>{view.name}</h2><p>{view.display === 'cards' ? 'Gallery' : view.display === 'list' ? 'List' : view.display} · {result.records.total.value} records</p>{printActions}</header>{view.display === 'list' ? <RecordList view={result.view} schema={result.schema} rows={result.records.items} evaluatedAt={result.records.evaluatedAt} /> : view.display === 'grid' ? <RecordsGrid schema={result.schema} rows={records} visible={result.view.fields} groupBy={result.view.groupBy.length ? result.view.groupBy : undefined} selection={selection} onSelection={setSelection} match={match} /> : view.display === 'board' && view.layout.boardFieldId ? <RecordBoard schema={result.schema} rows={records} visible={result.view.fields} boardFieldId={view.layout.boardFieldId} titleFieldId={view.layout.titleFieldId} name={view.name} coverFieldId={result.view.layout.coverFieldId} coverFit={result.view.coverFit} match={match} /> : ['calendar', 'timeline', 'agenda'].includes(view.display) ? <DateViews schema={result.schema} records={records} view={result.view} match={match} timezone={result.timezone} revision={result.records.evaluatedAt} /> : <RecordGallery schema={result.schema} rows={records} visible={result.view.fields} titleFieldId={result.view.layout.titleFieldId} groupBy={result.view.groupBy} coverFieldId={result.view.layout.coverFieldId} coverFit={result.view.coverFit} match={match} />}{view.display !== 'timeline' && cursor && <button className="cr-button cr-button--quiet" onClick={() => setCursor(undefined)}>First page</button>}{view.display !== 'timeline' && result.records.nextCursor && <button className="cr-button cr-button--quiet" onClick={() => setCursor(result.records.nextCursor!)}>Next page</button>}</section></ViewFormatting>
}

function ViewSettings({ view, tableSchema, onChanged }: { view: View; tableSchema: EntitySchema; onChanged: () => void }) {
  const [editing, setEditing] = useState(false), [removing, setRemoving] = useState(false)
  const schema = useResource<EntitySchema>(editing ? `/api/v1/apps/${view.appId}/entities/${view.entityId}` : null)
  const command = useCommand<{ deletedId: string }>(`delete-view:${view.id}`)
  useEffect(() => { if (command.result.state === 'committed') onChanged() }, [command.result.state])
  return <div className="cr-stack">{view.locked&&<p className="cr-notice">Locked view · only creators can change its definition.</p>}<div className="cr-actions"><button type="button" className="cr-button cr-button--quiet" disabled={view.access?.canEdit===false} onClick={() => setEditing(value => !value)}>{editing ? 'Close view editor' : 'Edit view'}</button>{!view.shipped && <button type="button" className="cr-button cr-button--quiet" disabled={view.access?.canEdit===false} onClick={() => setRemoving(true)}>Delete view</button>}</div><ViewHistory id={view.id} />{view.access?.canShare && <ViewShareSettings view={view} schema={tableSchema} />}{editing && <ResourceState resource={schema.resource} operation="view fields" retry={schema.refresh}>{value => <SaveRecordView schema={value} initial={view} query={{ filter: view.filter, sort: view.sort, groupBy: view.groupBy }} fields={view.fields} onSaved={onChanged} />}</ResourceState>}{removing && <div className="cr-notice"><p>Delete “{view.name}”? Its records remain available.</p><button type="button" className="cr-button cr-button--danger" disabled={!['idle','failed'].includes(command.result.state)} onClick={() => void command.submit('/api/v1/commands/view.delete', { viewId: view.id }, [{ ref: { appId: view.appId, entityId: RECORD_VIEW_ENTITY_ID, recordId: view.id }, version: view.version }])}>Delete this view</button><button type="button" className="cr-button cr-button--quiet" onClick={() => setRemoving(false)}>Keep view</button></div>}<CommandFeedback {...command} /></div>
}
