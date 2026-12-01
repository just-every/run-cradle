import {useId} from 'react'
import {canCopyField,type CreateRecordAction} from '../../domains/automations/create-record-mapping'
import type {EntitySchema,Field} from '../../domains/records/contracts'
import {FieldInput} from '../records/record-fields'
import {useResource} from '../shared/api'
import {ResourceState} from '../shared/presentation'

type Mapping=CreateRecordAction['mappings'][string]
const fixedValue=(field:Field):Mapping=>({kind:'fixed',value:field.type==='boolean'?false:null})

export function CreateRecordActionEditor({action,onChange,appId,source}:{action:CreateRecordAction;onChange:(action:CreateRecordAction)=>void;appId:string;source:EntitySchema}){
 const tables=useResource<{items:EntitySchema[]}>(`/api/v1/apps/${appId}/entities`)
 const prefix=useId()
 return <ResourceState resource={tables.resource} operation="destination tables" retry={tables.refresh}>{({items})=>{
  const destination=items.find(table=>table.id===action.entityId)
  const writable=(table:EntitySchema|undefined)=>table?.fields.filter(field=>!field.readOnly&&field.type!=='computed')??[]
  const fields=writable(destination),optional=fields.filter(field=>!Object.hasOwn(action.mappings,field.id))
  function setMapping(id:string,mapping:Mapping){
   onChange({...action,mappings:{...action.mappings,[id]:mapping}})
  }
  return <>
   <label className="cr-field">Destination table<select aria-label="Destination table" required value={action.entityId} onChange={event=>{
    const table=items.find(table=>table.id===event.target.value)
    const required=writable(table).filter(field=>field.required&&field.defaultValue===undefined)
    onChange({...action,entityId:event.target.value,mappings:Object.fromEntries(required.map(field=>[field.id,fixedValue(field)]))})
   }}><option value="">Choose a table</option>{items.map(table=><option key={table.id} value={table.id}>{table.label}</option>)}</select></label>
   {destination&&<>
    {fields.filter(field=>Object.hasOwn(action.mappings,field.id)).map(field=>{
     const mapping=action.mappings[field.id]!,inputId=`${prefix}-${field.id}`
     const sources=source.fields.filter(candidate=>canCopyField(candidate,field))
     const required=field.required&&field.defaultValue===undefined
     return <fieldset key={field.id} className="cr-card cr-stack">
      <legend>{field.label}</legend>
      <label className="cr-field">Value source<select aria-label="Value source" value={mapping.kind} onChange={event=>setMapping(field.id,event.target.value==='field'?{kind:'field',fieldId:''}:fixedValue(field))}>
       <option value="fixed">Fixed value</option><option value="field" disabled={!sources.length}>Triggering record field</option>
      </select></label>
      {mapping.kind==='field'?<label className="cr-field">Trigger field<select aria-label="Trigger field" required value={mapping.fieldId} onChange={event=>setMapping(field.id,{kind:'field',fieldId:event.target.value})}>
       <option value="">Choose a field</option>{sources.map(candidate=><option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
      </select></label>:<div className="cr-stack"><label htmlFor={inputId}>Fixed value</label><FieldInput inputId={inputId} entityId={destination.id} appId={appId} field={field} value={mapping.value} onChange={value=>setMapping(field.id,{kind:'fixed',value})}/></div>}
      {!required&&<button type="button" className="cr-button cr-button--quiet" onClick={()=>{
       const mappings={...action.mappings}
       delete mappings[field.id]
       onChange({...action,mappings})
      }}>Remove {field.label} mapping</button>}
     </fieldset>
    })}
    {optional.length>0&&<label className="cr-field">Add field mapping<select aria-label="Add field mapping" value="" onChange={event=>{
     const field=optional.find(field=>field.id===event.target.value)
     if(field)setMapping(field.id,fixedValue(field))
    }}><option value="">Choose a field</option>{optional.map(field=><option key={field.id} value={field.id}>{field.label}</option>)}</select></label>}
   </>}
  </>
 }}</ResourceState>
}
