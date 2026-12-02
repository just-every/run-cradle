import type { Ref } from '../../../contracts/primitives'

export type PrintSource = ({ kind: 'record' } & Ref) | { kind: 'view'; viewId: string }
export type PrintDestination = 'printer' | 'pdf'

export function PrintActions({ source }: { source: PrintSource }) {
  const href = (destination: PrintDestination) => '/app/records/print?' + new URLSearchParams({ ...source, destination })
  return <>
    <a className="cr-button cr-button--quiet" href={href('printer')} target="_blank" rel="noopener">Print</a>
    <a className="cr-button cr-button--quiet" href={href('pdf')} target="_blank" rel="noopener">Save as PDF</a>
  </>
}
