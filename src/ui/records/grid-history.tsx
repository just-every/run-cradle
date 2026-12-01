import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Ref, RevisionRef } from '../../contracts/primitives'
import type { EntitySchema, RecordRow } from '../../domains/records/contracts'
import type { RestoreRecordResult, TrashRecordResult } from '../../domains/records/trash/history'
import { useCommand, type MutationState } from '../shared/api'
import { CommandFeedback } from '../shared/presentation'
import { useTableHistorySession, type HistoryChange, type HistoryEntry } from './grid-history-session'

export type HistoryResult = { rows: RecordRow[]; inverse: HistoryChange[] }
type Result = HistoryResult | TrashRecordResult | RestoreRecordResult
type Direction = 'edit' | 'undo' | 'redo'
type History = {
  accept(result: HistoryResult | TrashRecordResult): void
  acceptCreation(row: RecordRow): void
  setWriterBusy(busy: boolean): void
  clearFeedback(): void
  busy: boolean
  execute(rows: HistoryChange[], records: RecordRow[]): Promise<boolean>
  undo(): void
  redo(): void
  canUndo: boolean
  canRedo: boolean
  feedback: ReactNode
  reconcile(rows: RecordRow[]): RecordRow[]
}
const Context = createContext<History | null>(null)
const settled = (state: MutationState<unknown>['state']) => ['idle', 'failed', 'committed', 'cancelled'].includes(state)
const refKey = (ref: Ref) => `${ref.appId}:${ref.entityId}:${ref.recordId}`
const stackLimit = 50

export function GridHistoryProvider({ schema, children, onTrashed }: { schema: EntitySchema; children: ReactNode; onTrashed?: (record: RevisionRef) => void }) {
  const command = useCommand<Result>(`grid:${schema.appId}:${schema.id}`)
  const store = useTableHistorySession(schema)
  const acceptedRows = useRef(new Map<string, RecordRow>())
  const handled = useRef('')
  const [writerBusy, setWriterBusy] = useState(false)
  const busy = !store.ready || writerBusy || !settled(command.result.state)

  function advance(kind: Direction, revisions: RevisionRef[], entry?: HistoryEntry) {
    const committed = new Map(revisions.map(revision => [refKey(revision.ref), revision]))
    const rebase = (stack: HistoryEntry[]) => stack.map(item => {
      // Restore uses the revisions captured in Trash, including the records whose links were removed.
      if (item.kind === 'restore') return item
      const expected = item.expected.map(previous => {
        const current = committed.get(refKey(previous.ref))
        // Whole-record actions may advance over this tab's consecutive writes only.
        // Cell actions also check audited changes and their individual values.
        return current && ('rows' in item || current.version === previous.version + 1) ? current : previous
      })
      return { ...item, expected }
    })
    const append = (stack: HistoryEntry[]) => entry ? [...stack, entry].slice(-stackLimit) : stack
    store.update(stacks => {
      if (kind === 'undo') return { undo: rebase(stacks.undo.slice(0, -1)), redo: append(rebase(stacks.redo)) }
      if (kind === 'redo') return { redo: rebase(stacks.redo.slice(0, -1)), undo: append(rebase(stacks.undo)) }
      return entry ? { undo: append(rebase(stacks.undo)), redo: [] } : stacks
    })
  }
  function accept(result: Result, kind: Direction = 'edit') {
    if ('deleted' in result) {
      advance(kind, result.revisions, { kind: 'restore', ref: result.deleted, expected: result.revisions, effects: result.effects })
      return
    }
    if ('restored' in result) {
      advance(kind, result.revisions, { kind: 'trash', ref: result.root, expected: result.revisions, effects: result.effects })
      return
    }
    for (const row of result.rows) {
      if ((acceptedRows.current.get(row.id)?.version ?? 0) < row.version) acceptedRows.current.set(row.id, row)
    }
    const rows = new Map(result.rows.map(row => [row.id, row]))
    const expected = result.inverse.map(change => {
      const row = rows.get(change.recordId)!
      return { ref: row.ref, version: row.version }
    })
    const inverse = result.inverse.map(change => {
      const row = rows.get(change.recordId)!
      const ifValues = Object.fromEntries(Object.keys(change.changes).map(id => {
        const cell = row.fields[id]
        if (cell?.state !== 'value') throw Error('Undo requires readable changed cells.')
        return [id, cell.value]
      }))
      return { ...change, unchangedSince: row.version, ifValues }
    })
    advance(kind, expected, inverse.length ? { rows: inverse, expected } : undefined)
  }

  useEffect(() => {
    if (!store.ready || command.result.state !== 'committed' || command.result.commandId === handled.current) return
    handled.current = command.result.commandId
    const direction = command.intent === 'undo' || command.intent === 'redo' ? command.intent : 'edit'
    accept(command.result.value, direction)
    if ('deleted' in command.result.value) onTrashed?.(command.result.value.revisions[0]!)
    window.dispatchEvent(new Event('records-changed'))
  }, [command.result, store.ready])

  async function send(entry: HistoryEntry, kind: Direction) {
    if (busy) return false
    if ('rows' in entry) {
      if (!entry.rows.length) return false
      return !!await command.submit('/api/v1/commands/record.patch', { appId: schema.appId, entityId: schema.id, rows: entry.rows }, entry.expected, undefined, kind)
    }
    const { ref, effects, expected } = entry
    return entry.kind === 'trash'
      ? !!await command.submit('/api/v1/commands/record.delete', { ref, confirmation: ref.recordId, history: { effects } }, expected, undefined, kind)
      : !!await command.submit('/api/v1/commands/record.restore', { ref }, expected, undefined, kind)
  }

  const undo = store.undo.at(-1), redo = store.redo.at(-1)
  const history: History = {
    reconcile: rows => rows.map(row => {
      const accepted = acceptedRows.current.get(row.id)
      if (!accepted || accepted.version <= row.version) return row
      // Keep the committed values while the read catches up, within its authority projection.
      return { ...row, version: accepted.version, fields: Object.fromEntries(Object.entries(row.fields).map(([id, cell]) => [id, cell.state === 'value' ? accepted.fields[id] ?? cell : cell])) }
    }),
    clearFeedback: command.reset, accept, busy, setWriterBusy,
    acceptCreation: row => advance('edit', [], { kind: 'trash', ref: row.ref, expected: [{ ref: row.ref, version: row.version }], effects: null }),
    canUndo: !!undo && !busy, canRedo: !!redo && !busy,
    execute: (rows, records) => send({ rows, expected: records.filter(row => rows.some(item => item.recordId === row.id)).map(row => ({ ref: row.ref, version: row.version })) }, 'edit'),
    undo: () => { if (undo) void send(undo, 'undo') },
    redo: () => { if (redo) void send(redo, 'redo') },
    feedback: <><CommandFeedback {...command} />{store.error && <div className="cr-notice" role="alert"><p>{store.error}</p><button type="button" className="cr-button cr-button--quiet" onClick={store.clear}>Clear undo history</button></div>}{command.result.state === 'failed' && command.result.error.detail.issues && <div className="cr-notice" role="alert"><ul>{command.result.error.detail.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul></div>}</>,
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable="true"],[role="textbox"]')) return
      event.preventDefault(); event.shiftKey ? history.redo() : history.undo()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [history])
  return <Context.Provider value={history}>{children}</Context.Provider>
}
export function useGridHistory() { const value = useContext(Context); if (!value) throw Error('Grid history needs a table.'); return value }

export function useRecordHistoryWriter(state: MutationState<unknown>['state']) {
  const history = useContext(Context)
  const setBusy = history?.setWriterBusy
  useEffect(() => {
    if (!setBusy || settled(state)) return
    setBusy(true)
    return () => setBusy(false)
  }, [setBusy, state])
  return history
}
