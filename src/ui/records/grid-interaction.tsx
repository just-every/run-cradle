import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from 'react'
import type { CellValue } from '../../contracts/primitives'
import type { Field, RecordRow } from '../../domains/records/contracts'
import { gridClipboard, gridText, gridValue, parseGridText } from './grid-values'
import { useGridHistory } from './grid-history'
import { locateSelection, selectCells, type GridSelection, type Point } from './grid-selection'

type Editing = { record: RecordRow; field: Field }
const first = { row: 0, column: 0 }
const initial = { anchor: first, end: first, bounds: { top: 0, bottom: 0, left: 0, right: 0 } }

export function useGridInteraction(rows: RecordRow[], fields: Field[], cellSelectionRef?: RefObject<GridSelection | null>) {
  const history = useGridHistory()
  const [selection, setSelection] = useState<GridSelection | null>(() => cellSelectionRef?.current ?? null)
  const range = selection && locateSelection(rows, fields, selection)
  const { anchor, end, bounds } = range ?? initial
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null), [draft, setDraft] = useState(''), [errors, setErrors] = useState<string[]>([])
  const region = useRef<HTMLDivElement>(null)
  const focusRequested = useRef(false)
  const writable = (row: RecordRow, field: Field) => !field.readOnly && field.type !== 'computed' && row.fields[field.id]?.state === 'value' && row.allowedActions.some(action => action.action === 'record.patch' && action.enabled)

  // A query change briefly unmounts the working grid. Keep only cell IDs in
  // the table, never a row snapshot, a draft, or a previous query's offsets.
  useLayoutEffect(() => {
    if (selection && !range?.intact) {
      // Editing a filter field can remove the focused row. Keep the keyboard
      // in the grid without giving its replacement a paste target.
      if (!range && document.activeElement === document.body) region.current?.focus({ preventScroll: true })
      setSelection(range ? selectCells(rows, fields, end, end) : null)
      setNotice(range ? 'The range changed. Only one cell is selected.' : 'The selection is no longer visible. Select a cell to continue.')
    } else if (cellSelectionRef) cellSelectionRef.current = selection
  }, [selection, range?.intact, cellSelectionRef])
  function activate(point: Point) {
    if (editing || (range && point.row === end.row && point.column === end.column)) return
    setNotice(''); setSelection(selectCells(rows, fields, point, point))
  }
  function focus(point: Point, extend = false) {
    if (editing) { region.current?.querySelector<HTMLInputElement>('.cr-cell-editor input')?.focus(); return }
    if (!rows.length || !fields.length) return
    const next = { row: Math.max(0, Math.min(rows.length - 1, point.row)), column: Math.max(0, Math.min(fields.length - 1, point.column)) }
    focusRequested.current = true
    setNotice('')
    setSelection(extend && range?.intact ? range.extend(next) : selectCells(rows, fields, extend ? anchor : next, next))
  }
  function edit(point: Point) {
    const row = rows[point.row], field = fields[point.column]
    if (editing || !row || !field || !writable(row, field) || history.busy) return
    const cell = row.fields[field.id]
    setNotice('')
    setSelection(selectCells(rows, fields, point, point))
    setEditing({ record: row, field })
    setDraft(gridText(field, cell?.state === 'value' ? cell.value : null))
    setErrors([])
  }
  async function apply(matrix: string[][], start: Point, pasted = false) {
    if (history.busy) return false
    history.clearFeedback()
    // A background read must never advance an open draft's identity or expected version.
    if (editing && (matrix.length !== 1 || matrix[0]?.length !== 1)) return false
    const sourceRows = editing ? [editing.record] : rows
    const failures: string[] = [], changes: { recordId: string; changes: Record<string, CellValue> }[] = []
    for (let r = 0; r < matrix.length; r++) {
      const row = editing ? editing.record : rows[start.row + r], values: Record<string, CellValue> = {}
      if (!row) { failures.push(`Row ${start.row + r + 1}: paste exceeds the loaded records. Add records or load the next page first.`); continue }
      for (let c = 0; c < matrix[r]!.length; c++) {
        const field = editing ? editing.field : fields[start.column + c]
        if (!field) { failures.push(`Row ${start.row + r + 1}, column ${start.column + c + 1}: paste exceeds the visible columns.`); continue }
        if (!writable(row, field)) { failures.push(`Row ${start.row + r + 1}, ${field.label}: this cell is read-only.`); continue }
        try { values[field.id] = gridValue(field, matrix[r]![c]!) } catch (error) { failures.push(`Row ${start.row + r + 1}, ${field.label}: ${error instanceof Error ? error.message : 'Invalid value'}`) }
      }
      changes.push({ recordId: row.id, changes: values })
    }
    setErrors(failures)
    if (failures.length) return false
    const committed = await history.execute(changes, sourceRows)
    if (committed) {
      if (editing) focusRequested.current = true
      if (pasted) {
        const last = { row: start.row + matrix.length - 1, column: start.column + matrix[0]!.length - 1 }
        // Keep the focused corner and don't take back a selection the user
        // moved while the command was in flight.
        if (last.row !== bounds.bottom || last.column !== bounds.right) {
          const next = selectCells(rows, fields, last, start)
          setSelection(current => current === selection ? next : current)
        }
      }
      setEditing(null); setErrors([])
    }
    return committed
  }
  function cancel() {
    if (history.busy) return
    focusRequested.current = true
    history.clearFeedback(); setEditing(null); setDraft(''); setErrors([])
  }
  function isCellClipboardEvent(event: ClipboardEvent) {
    return !editing && !!range && (event.target === region.current || (event.target as HTMLElement).matches('td[data-grid-row]'))
  }
  function paste(event: ClipboardEvent) {
    if (!isCellClipboardEvent(event)) return
    event.preventDefault()
    setNotice('')
    try { void apply(parseGridText(event.clipboardData.getData('text/plain')), { row: bounds.top, column: bounds.left }, true) } catch (error) { setErrors([error instanceof Error ? error.message : 'Invalid paste']) }
  }
  function copy(event: ClipboardEvent) {
    if (!isCellClipboardEvent(event)) return
    const text = gridClipboard(rows.slice(bounds.top, bounds.bottom + 1).map(row => fields.slice(bounds.left, bounds.right + 1).map(field => { const cell = row.fields[field.id]; return cell?.state === 'value' ? gridText(field, cell.value) : '' })))
    event.preventDefault(); event.clipboardData.setData('text/plain', text)
  }
  function key(event: KeyboardEvent) {
    if (editing || (event.target as HTMLElement).closest('a,button,input,textarea,select')) return
    const modifier = event.metaKey || event.ctrlKey
    if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? history.redo() : history.undo(); return }
    if (modifier && event.key.toLowerCase() === 'd') { event.preventDefault(); fill(); return }
    const moves: Record<string, Point> = { ArrowDown: { row: end.row + 1, column: end.column }, ArrowUp: { row: end.row - 1, column: end.column }, ArrowLeft: { row: end.row, column: end.column - 1 }, ArrowRight: { row: end.row, column: end.column + 1 } }
    if (moves[event.key]) { event.preventDefault(); focus(moves[event.key]!, event.shiftKey) }
    else if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault()
      if (range) edit(end)
      else focus(first)
    }
    else if (event.key === 'Escape') { setErrors([]); focus(anchor) }
  }
  function fill() {
    const first = rows[bounds.top]
    if (editing || !first || bounds.bottom === bounds.top) return
    const values = fields.slice(bounds.left, bounds.right + 1).map(field => { const cell = first.fields[field.id]; return cell?.state === 'value' ? gridText(field, cell.value) : '' })
    void apply(Array.from({ length: bounds.bottom - bounds.top }, () => values), { row: bounds.top + 1, column: bounds.left })
  }
  useLayoutEffect(() => {
    if (editing) return
    const active = document.activeElement
    const cellFocused = active?.matches('td[data-grid-row]') && region.current?.contains(active)
    if (range && (focusRequested.current || cellFocused)) {
      const cell = region.current?.querySelector<HTMLElement>('td[data-grid-row][tabindex="0"]')
      cell?.focus({ preventScroll: true })
      cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    focusRequested.current = false
  }, [editing, selection, end.row, end.column])
  useEffect(() => {
    if (!editing) return
    const rowIndex = rows.findIndex(row => row.id === editing.record.id), column = fields.findIndex(field => field.id === editing.field.id)
    if (rowIndex < 0 || column < 0 || !writable(rows[rowIndex]!, fields[column]!)) {
      setEditing(null); setDraft(''); setErrors(['The edited cell is no longer available in this view. Nothing was saved.'])
    }
  }, [rows, editing?.record.id, editing?.field.id, fields.map(field => `${field.id}:${field.readOnly}`).join(',')])
  return { history, region, end, editing, draft, setDraft, cancel, errors, bounds, focus, edit, apply, paste, copy, key, fill, writable,
    activate, notice, hasSelection: !!range,
    selected: (row: number, column: number) => !!range && row >= bounds.top && row <= bounds.bottom && column >= bounds.left && column <= bounds.right }
}
