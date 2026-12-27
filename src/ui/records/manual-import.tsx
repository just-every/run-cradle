import {SheetsSource,type SheetsCapture} from './sheets-source'
import {encodeCsv} from '../../domains/portability/csv'
import { useEffect, useState } from 'react'
import type { EntitySchema } from '../../domains/records/contracts'
import type { CsvImportPreview, CsvImportSummary } from '../../domains/records/csv-import-contracts'
import { csvMatchFields, csvMatchInput } from '../../domains/records/csv-mapping-contracts'
import { parseCsv } from '../../domains/portability/csv'
import { readApi, useCommand } from '../shared/api'
import { CommandFeedback } from '../shared/presentation'
import { ManualImportPreview } from './manual-import-preview'
import { ManualImportMappings } from './manual-import-mappings'
import { ManualImportMatch } from './manual-import-match'

export function ManualImport({ schema, onClose, onSaved }: {
  schema: EntitySchema; onClose: () => void; onSaved: (summary: CsvImportSummary) => void
}) {
  const [workbook,setWorkbook]=useState<{filename:string;base64:string;sheet:string}|null>(null),[sheets,setSheets]=useState<{name:string;headers:string[]}[]>([])
  const [sheetSource,setSheetSource]=useState<SheetsCapture|null>(null),[sheetName,setSheetName]=useState(''),[scheduleMessage,setScheduleMessage]=useState('')
  function useSheet(source:SheetsCapture,name:string){const sheet=source.sheets.find(s=>s.name===name)!;setSheetSource(source);setSheetName(name);setWorkbook(null);setCsv(encodeCsv(sheet.headers,sheet.rows.map(row=>row.map(cell=>cell.value===null?'':String(cell.value)))));setHeaders(sheet.headers);setMapping({});setMatch(['']);setPreview(null)}
  async function schedule(enabled:boolean){setBusy(true);setError('');try{await readApi('/api/v1/records/sheets-schedule',{method:'POST',body:JSON.stringify({appId:schema.appId,entityId:schema.id,connectionId:sheetSource!.connectionId,sheet:sheetName,mapping:Object.entries(mapping).filter(([,id])=>id).map(([column,fieldId])=>({column,fieldId})),mergeFieldId:merge,enabled})});setScheduleMessage(enabled?'Hourly merge enabled. It pauses if owner rights, consent or mapping become unavailable.':'Hourly merge paused.')}catch(e){setError(e instanceof Error?e.message:'Schedule could not be saved.')}finally{setBusy(false)}}
  const [csv, setCsv] = useState(''), [headers, setHeaders] = useState<string[]>([])
  const [loadedCsv, setLoadedCsv] = useState('')
  const sourceLabel = workbook ? `${workbook.filename} · ${workbook.sheet}` : loadedCsv
  const [mapping, setMapping] = useState<Record<string, string>>({}), [match, setMatch] = useState<string[]>([''])
  const merge = match[0] ?? ''
  const [preview, setPreview] = useState<CsvImportPreview | null>(null), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [mappingBusy,setMappingBusy] = useState(false), [confirmed, setConfirmed] = useState(false)
  const command = useCommand<CsvImportSummary>(`manual-import:${schema.appId}:${schema.id}`)
  const fields = schema.fields.filter(field => !field.readOnly && field.type !== 'computed')
  const columns = Object.entries(mapping).filter(([, id]) => id).map(([column, fieldId]) => ({ column, fieldId }))
  const selection = { mapping: columns, ...csvMatchInput(match) }
  const mappedIds = columns.map(column => column.fieldId)
  const repeatedField = new Set(mappedIds).size !== mappedIds.length
  const canPreview = mappedIds.length > 0 && !repeatedField && match.every(id => id === '_record_id' || mappedIds.includes(id))
  function resetMapping(columns: string[]) {
    setMapping(Object.fromEntries(columns.map(header => [header, fields.find(field => field.label === header)?.id ?? ''])))
    setMatch([''])
  }
  function mapColumn(header: string, fieldId: string) {
    const next = { ...mapping, [header]: fieldId }
    setMapping(next)
    const remaining = new Set(Object.values(next))
    setMatch(match.map(id => id === '_record_id' || remaining.has(id) ? id : ''))
  }
  const committing = ['submitting', 'pending', 'unknown'].includes(command.result.state)
  useEffect(() => {
    if (command.result.state === 'committed') onSaved(command.result.value)
  }, [command.result.state])

  async function load(file: File) {
    setLoadedCsv('')
    setBusy(true); setError(''); setSheetSource(null);setScheduleMessage(''); setWorkbook(null);setSheets([]); setCsv(''); setHeaders([]); resetMapping([]); setPreview(null); setConfirmed(false)
    try {
      if(file.size>10485760)throw new Error('Import fileBytes limit 10485760 exceeded. Split the workbook.')
      const bytes = new Uint8Array(await file.arrayBuffer())
      if(/\.xls[xm]$/i.test(file.name)){let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));const base64=btoa(binary),choices=(await readApi<{name:string;headers:string[]}[]>('/api/v1/records/workbook-sheets',{method:'POST',body:JSON.stringify({filename:file.name,base64})})).data;setSheets(choices);setWorkbook({filename:file.name,base64,sheet:choices[0]!.name});setHeaders(choices[0]!.headers);resetMapping(choices[0]!.headers);return}
      const parsed = parseCsv(bytes)
      setLoadedCsv(`${file.name} · ${parsed.rows.length} ${parsed.rows.length === 1 ? 'row' : 'rows'}`)
      setCsv(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); setHeaders(parsed.headers)
      resetMapping(parsed.headers)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not read CSV.') }
    finally { setBusy(false) }
  }
  async function prepare() {
    if (!canPreview || busy || mappingBusy) return
    setBusy(true); setError('')
    try {
      setPreview((await readApi<CsvImportPreview>('/api/v1/records/import-preview', { method: 'POST', body: JSON.stringify({
        appId: schema.appId, entityId: schema.id, ...(workbook?{workbook}:{csv}), ...selection,
      }) })).data)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Import preview failed.') }
    finally { setBusy(false) }
  }
  return <section className="cr-card cr-stack">
    <header className="cr-page-header"><h2>Import {schema.label}</h2><button className="cr-button cr-button--quiet" disabled={busy || mappingBusy || committing} onClick={onClose}>Close import</button></header>
    <p>Rows missing from the file stay in the table. Skip a column to keep existing values. A blank cell in a mapped column can clear a value.</p>
    {!sheetSource && sourceLabel && <p role="status" className="cr-import-source">Loaded {sourceLabel}</p>}
    <form hidden={!!preview} className="cr-form" onSubmit={event => { event.preventDefault(); void prepare() }}>
      <fieldset disabled={busy || mappingBusy}><legend>Match columns</legend>
        <label className="cr-field">CSV or Excel file
          <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            // Re-selecting a corrected file at the same path must read the new bytes.
            onClick={event => { event.currentTarget.value = '' }}
            onChange={event => { if (event.target.files?.[0]) void load(event.target.files[0]) }} />
        </label>
        <SheetsSource disabled={busy||mappingBusy} onLoad={source=>useSheet(source,source.sheets[0]!.name)} />
        {sheetSource&&<label className="cr-field">Google worksheet<select value={sheetName} onChange={event=>useSheet(sheetSource,event.target.value)}>{sheetSource.sheets.map(s=><option key={s.name}>{s.name}</option>)}</select></label>}
        {workbook&&<label className="cr-field">Worksheet<select value={workbook.sheet} onChange={event=>{const sheet=sheets.find(s=>s.name===event.target.value)!;setWorkbook({...workbook,sheet:sheet.name});setHeaders(sheet.headers);resetMapping(sheet.headers)}}>{sheets.map(sheet=><option key={sheet.name}>{sheet.name}</option>)}</select></label>}
        <ManualImportMappings schema={schema} headers={headers} selection={selection} canSave={canPreview}
          onBusyChange={setMappingBusy} onReset={() => resetMapping(headers)} onUse={saved => {
            const ids = csvMatchFields(saved)
            if (sheetSource && ids.length !== 1) throw new Error('Choose a single matching field for a connected sheet.')
            setMapping(Object.fromEntries(saved.mapping.map(item => [item.column, item.fieldId]))); setMatch(ids)
          }}>
          {headers.map(header => <label className="cr-field" key={header}>{header}<select value={mapping[header] ?? ''} onChange={event => mapColumn(header, event.target.value)}>
            <option value="">Skip column</option>{fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
          </select></label>)}
          {repeatedField && <p role="alert" className="cr-error">Map each field only once. Skip any extra columns.</p>}
          <ManualImportMatch fields={fields} mappedIds={mappedIds} match={match} onChange={setMatch}
            local={!sheetSource} recovery={headers.includes('_record_id')} />
        </ManualImportMappings>
      </fieldset>
      <button className="cr-button" disabled={(!csv&&!workbook) || !canPreview || busy || mappingBusy}>Preview import</button>
    </form>
    {preview && <>
      <h3>Review import</h3>{sheetSource&&<div className="cr-actions"><button type="button" className="cr-button" disabled={busy||committing||!confirmed} onClick={()=>void schedule(true)}>Enable hourly merge</button><button type="button" className="cr-button cr-button--quiet" disabled={busy||committing} onClick={()=>void schedule(false)}>Pause hourly merge</button></div>}{scheduleMessage&&<p role="status">{scheduleMessage}</p>}
      <p>{match.length ? `Matching on ${match.map(id => id === '_record_id' ? 'original record ID' : fields.find(field => field.id === id)?.label).join(' + ')}` : 'Creating every valid row without matching. A repeat can create duplicates.'}</p>
      <p>{preview.creates} new · {preview.updates} updated · {preview.unchanged} unchanged · {preview.rejected} rejected</p>
      {preview.creates > 0 && <p>New rows show the values from your file. Unmapped fields use table defaults or start blank.</p>}
      {preview.warnings.length > 0 && <ul aria-label="Import warnings">{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      <ManualImportPreview key={preview.id} schema={schema} preview={preview} />
      {preview.rejected > 0 && <p>Rejected rows will be skipped. Choose Change import to adjust matching or load a corrected file, then preview again.</p>}
      {preview.rows.length > 0 ? <>
        <label className="cr-choice"><input type="checkbox" disabled={committing} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />Import these reviewed changes</label>
        <button className="cr-button" disabled={!confirmed || !['idle', 'failed'].includes(command.result.state)} onClick={() => void command.submit('/api/v1/commands/records.import-commit', { previewId: preview.id }, [])}>Import records</button>
      </> : <p role="alert" className="cr-error">No valid rows to import. Correct the rejected rows and preview again.</p>}
      <button className="cr-button cr-button--quiet" disabled={committing} onClick={() => { setPreview(null); setConfirmed(false); command.reset() }}>Change import</button>
      <CommandFeedback {...command} />
    </>}
    {error && <p role="alert" className="cr-error">{error}</p>}
  </section>
}
