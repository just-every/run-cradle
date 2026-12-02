import type { SourceColumn } from './contracts'
import { ImportInputError } from './input-error'

/** List records uses one key convention per response. Field names may themselves be field IDs. */
export function airtableFieldKeys(columns:SourceColumn[], pageKeys:Iterable<string>):Map<string,string> {
 const ids = new Map(columns.map(column=>[column.key,column.key]))
 const labels = new Map(columns.map(column=>[column.label,column.key]))
 const keys = new Set(pageKeys)
 let usesNames = false, usesIds = false
 for(const key of keys){
  if(ids.has(key)&&!labels.has(key))usesIds = true
  if(labels.has(key)&&!ids.has(key))usesNames = true
 }
 if(usesIds&&usesNames)throw new ImportInputError('Airtable page mixes field names and IDs. Capture the whole page using one field-key format.')
 const mapping = new Map<string,string>()
 for(const key of keys){
  const id = ids.get(key), named = labels.get(key)
  if(!usesNames&&!usesIds&&id&&named&&id!==named)
   throw new ImportInputError('Ambiguous Airtable field name and ID. Rename the colliding source field and capture the export again.')
  mapping.set(key,(usesNames?named:id??named)??key)
 }
 return mapping
}
