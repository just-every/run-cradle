import { useState } from 'react'
import { createUlid } from '../../../core/shared/ids'
import { interfaceLimits, type InterfaceLayout, type InterfaceOptions, type InterfaceSection } from '../../../domains/records/interfaces/definition'
import { useResource } from '../../shared/api'
import { ResourceState } from '../../shared/presentation'

type Tab = InterfaceLayout['tabs'][number]
export type Draft = { layout: InterfaceLayout; audience: string[] }
const section = (): InterfaceSection => ({ id: createUlid(), title: '', viewId: '', showDetails: true })
const tab = (): Tab => ({ id: createUlid(), title: '', sections: [section()] })
export const newDraft = (): Draft => ({ layout: { title: '', tabs: [tab()] }, audience: [] })
const button = 'cr-button cr-button--quiet'

function move<T>(items: T[], index: number, step: -1 | 1) {
  const next = [...items], [item] = next.splice(index, 1)
  if (item !== undefined) next.splice(index + step, 0, item)
  return next
}

function OrderControls({ name, index, count, onMove, onRemove }: {
  name: string; index: number; count: number; onMove(step: -1 | 1): void; onRemove(): void
}) {
  return <div className="cr-interface-actions">
    {index > 0 && <button type="button" className={button} onClick={() => onMove(-1)}>Move {name} up</button>}
    {index + 1 < count && <button type="button" className={button} onClick={() => onMove(1)}>Move {name} down</button>}
    {count > 1 && <button type="button" className={button} onClick={onRemove}>Remove {name}</button>}
  </div>
}

export function InterfaceEditor({ api, initial, busy, onPublish, onCancel }: {
  api: string; initial: Draft; busy: boolean; onPublish(draft: Draft): void; onCancel(): void
}) {
  const options = useResource<InterfaceOptions>(api + '/options')
  const [layout, setLayout] = useState(initial.layout), [audience, setAudience] = useState(initial.audience)
  const setTabs = (tabs: Tab[]) => setLayout({ ...layout, tabs })
  const setTab = (next: Tab) => setTabs(layout.tabs.map(item => item.id === next.id ? next : item))
  const choose = (id: string, checked: boolean) => setAudience(checked ? [...audience, id] : audience.filter(value => value !== id))
  return <section className="cr-card cr-interface-card">
    <h2>Design interface</h2>
    <ResourceState resource={options.resource} retry={options.refresh} operation="interface editor options">{({ grids, members }) =>
      <form className="cr-interface-stack" onSubmit={event => { event.preventDefault(); onPublish({ layout, audience }) }}>
        <fieldset disabled={busy} className="cr-interface-stack">
          <label className="cr-field">Page title<input required maxLength={120} value={layout.title} onChange={event => setLayout({ ...layout, title: event.target.value })} /></label>
          <fieldset className="cr-interface-stack">
            <legend>Publish to base members</legend>
            {members.map(member => <label key={member.id} className="cr-interface-check">
              <input type="checkbox" checked={audience.includes(member.id)}
                disabled={audience.length >= interfaceLimits.members && !audience.includes(member.id)}
                onChange={event => choose(member.id, event.target.checked)} />
              <span>{member.name}{member.email && <small className="cr-muted">{member.email}</small>}</span>
            </label>)}
            {audience.filter(id => !members.some(member => member.id === id)).map(id =>
              <label key={id} className="cr-interface-check"><input type="checkbox" checked onChange={() => choose(id, false)} /> Former base member</label>)}
          </fieldset>
          {!grids.length && <p role="status">Save a shared grid in Records to add it to this page.</p>}
          {layout.tabs.map((item, index) => <fieldset key={item.id} className="cr-interface-stack cr-interface-editor-group">
            <legend>Tab {index + 1}</legend>
            <label className="cr-field">Tab name<input required maxLength={120} value={item.title} onChange={event => setTab({ ...item, title: event.target.value })} /></label>
            {item.sections.map((part, position) => {
              const setSection = (next: InterfaceSection) => setTab({ ...item, sections: item.sections.map(value => value.id === next.id ? next : value) })
              const personFields = grids.find(grid => grid.id === part.viewId)?.personFields ?? []
              return <fieldset key={part.id} className="cr-interface-stack cr-interface-editor-group">
                <legend>Section {position + 1}</legend>
                <label className="cr-field">Section title<input required maxLength={120} value={part.title} onChange={event => setSection({ ...part, title: event.target.value })} /></label>
                <label className="cr-field">Saved grid<select required value={part.viewId} onChange={event => setSection({ ...part, viewId: event.target.value })}>
                  <option value="">Choose a saved grid</option>
                  {part.viewId && !grids.some(grid => grid.id === part.viewId) && <option value={part.viewId} disabled>Unavailable grid</option>}
                  {grids.map(grid => <option key={grid.id} value={grid.id}>{grid.table} · {grid.name}</option>)}
                </select></label>
                {(personFields.length > 0 || part.viewerFieldId) && <label className="cr-field">Records to show
                  <select value={part.viewerFieldId ?? ''} onChange={event => setSection({ ...part, viewerFieldId: event.target.value || undefined })}>
                    <option value="">All records in the saved grid</option>
                    {part.viewerFieldId && !personFields.some(field => field.id === part.viewerFieldId) &&
                      <option value={part.viewerFieldId} disabled>Unavailable person field</option>}
                    {personFields.map(field => <option key={field.id} value={field.id}>Viewer’s records by {field.label}</option>)}
                  </select>
                </label>}
                <label className="cr-interface-check"><input type="checkbox" checked={part.showDetails} onChange={event => setSection({ ...part, showDetails: event.target.checked })} /> Show record details</label>
                <OrderControls name="section" index={position} count={item.sections.length}
                  onMove={step => setTab({ ...item, sections: move(item.sections, position, step) })}
                  onRemove={() => setTab({ ...item, sections: item.sections.filter(value => value.id !== part.id) })} />
              </fieldset>
            })}
            {item.sections.length < interfaceLimits.sections && <button type="button" className={button} onClick={() => setTab({ ...item, sections: [...item.sections, section()] })}>Add section</button>}
            <OrderControls name="tab" index={index} count={layout.tabs.length}
              onMove={step => setTabs(move(layout.tabs, index, step))}
              onRemove={() => setTabs(layout.tabs.filter(value => value.id !== item.id))} />
          </fieldset>)}
          {layout.tabs.length < interfaceLimits.tabs && <button type="button" className={button} onClick={() => setTabs([...layout.tabs, tab()])}>Add tab</button>}
          <div className="cr-interface-actions">
            <button type="submit" className="cr-button cr-button--primary" disabled={!audience.length || !grids.length}>{busy ? 'Publishing…' : 'Publish version'}</button>
            <button type="button" className={button} onClick={onCancel}>Cancel</button>
          </div>
        </fieldset>
      </form>
    }</ResourceState>
  </section>
}
