// Keep the selected members, in anchor-to-focus order. A sort can leave the
// corners intact while putting a different record between them.
export type GridSelection = { records: string[]; fields: string[] }
export type Point = { row: number; column: number }

type Item = { id: string }
function span(items: Item[], from: number, to: number) {
  const ids = items.slice(Math.min(from, to), Math.max(from, to) + 1).map(item => item.id)
  return from > to ? ids.reverse() : ids
}

export function selectCells(rows: Item[], fields: Item[], anchor: Point, end: Point): GridSelection {
  return { records: span(rows, anchor.row, end.row), fields: span(fields, anchor.column, end.column) }
}

function locate(items: Item[], ids: string[]) {
  const positions = new Map(items.map((item, index) => [item.id, index]))
  const indices = ids.map(id => positions.get(id)).filter(index => index !== undefined)
  const start = indices[0], end = indices.at(-1)
  if (start === undefined || end === undefined) return null
  // Either original corner may have moved into the middle of a sorted block.
  const low = Math.min(...indices), high = Math.max(...indices)
  const intact = indices.length === ids.length && high - low + 1 === ids.length
  // Shift + arrows change one axis at a time. Preserve the other axis even
  // after a shuffle, and resize from the opposite edge when at a boundary.
  const fixed = end === low ? high : end === high ? low : start
  const extend = (next: number) => next === end ? ids : span(items, fixed, next)
  return { start, end, low, high, intact, extend }
}

export function locateSelection(rows: Item[], fields: Item[], selection: GridSelection) {
  const row = locate(rows, selection.records), column = locate(fields, selection.fields)
  if (!row || !column) return null
  const end = { row: row.end, column: column.end }
  // Never widen a selection across unrelated cells. Keep the last surviving
  // cell when the original rectangle can no longer be represented.
  const intact = row.intact && column.intact
  const anchor = intact ? { row: row.start, column: column.start } : end
  const bounds = intact
    ? { top: row.low, bottom: row.high, left: column.low, right: column.high }
    : { top: end.row, bottom: end.row, left: end.column, right: end.column }
  const extend = (next: Point) => ({ records: row.extend(next.row), fields: column.extend(next.column) })
  return { anchor, end, bounds, intact, extend }
}
