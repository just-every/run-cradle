import type { Cell } from '../../../contracts/primitives'
import type { Field, RecordRow } from '../../../domains/records/contracts'
import { CellDisplay } from '../record-fields'
import { StoreReferenceView } from '../store-reference-view'
import { PrintAttachment } from './print-attachment'

export function PrintCell({ field, cell, appId, row }: { field: Field; cell?: Cell; appId: string; row?: RecordRow }) {
  if (cell?.state === 'redacted') return null
  if (row && field.type === 'attachment' && cell?.state === 'value' && Array.isArray(cell.value)) {
    return <>{cell.value.map((item, index) => {
      if (!item || typeof item !== 'object') return null
      if ('fileId' in item) return <PrintAttachment key={`${index}:${item.fileId}`} fileId={item.fileId} />
      if ('reference' in item) return <StoreReferenceView key={index} reference={item.reference} record={{ ...row.ref, fieldId: field.id }} readOnly />
      return null
    })}</>
  }
  return <CellDisplay field={field} appId={appId} cell={cell} />
}

export function PrintFields({ fields, row }: { fields: Field[]; row: RecordRow }) {
  return <dl className="cr-print-fields">{fields.map(field => <div key={field.id}>
    <dt>{field.label}</dt>
    <dd><PrintCell field={field} cell={row.fields[field.id]} appId={row.ref.appId} row={row} /></dd>
  </div>)}</dl>
}
