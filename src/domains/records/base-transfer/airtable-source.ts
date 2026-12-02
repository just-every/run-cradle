import { Buffer } from 'node:buffer'
import type { z } from 'zod'
import { packSchema, permission, rosterSchema, schemaViews } from './airtable-responses'
import type { ImportIdentities, PreparedSource, UploadedArtifact } from './contracts'
import { canonical, hash } from './format'
import { ImportInputError } from './input-error'
import { prepareApiSource } from './source-api'
import { parseJson } from '../../../../vendor/base/modules/import-kit/src/readers/json'
import { ReaderError } from '../../../../vendor/base/modules/import-kit/src/readers/errors'
import { assertNoCredentials } from '../../../../vendor/base/modules/import-kit/src/provenance/identity'
import type { BaseRole } from '../manual/base-role'

export type AirtablePerson = {sourceId:string; email:string; name:string; role:BaseRole|null}
export type AirtableLoss = {kind:'view'|'form'|'interface'|'group'|'invitation'|'interface-access'|'attachment'|'field-behavior'|'not-exported'|'sensitivity-label'|'modified-time'; id:string; reason:string; tableId?:string; recordId?:string; fieldId?:string; scope?:string; currencyFormat?:{symbol:string;precision:number}}
export type AirtableSource = {baseId:string; name:string; people:AirtablePerson[]; losses:AirtableLoss[]}
const roles = [null,'read-only','commenter','editor','creator','owner'] as const
const collaboratorFields = new Set(['singleCollaborator','multipleCollaborators','createdBy','lastModifiedBy'])

function parse<T>(schema:z.ZodType<T>, body:string|undefined, label:string):T {
 try {
  const value = parseJson(body ?? '',{artifact:label})
  return schema.parse(value)
 } catch {
  throw new ImportInputError(`Invalid or missing Airtable ${label} response.`)
 }
}

/** Crockford base32 encoding of 128 bits from a domain-separated SHA-256 hash. */
export function airtableId(...coordinates:string[]):string {
 const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
 let n = BigInt('0x'+hash(canonical(['cradle-airtable-v1', ...coordinates])).slice(0,32)), id = ''
 for(let i=0; i<26; i++){id = alphabet[Number(n & 31n)]+id; n >>= 5n}
 return id
}

export function airtableIdentities(source:PreparedSource):ImportIdentities {
 const base = source.airtable!.baseId
 return {
  appId:airtableId('base',base),
  tables:Object.fromEntries(source.tables.map(table=>[table.key,{
   entityId:airtableId('table',base,table.key),
   fields:Object.fromEntries(table.columns.map(column=>[column.key,airtableId('field',base,table.key,column.key)])),
   records:Object.fromEntries(table.rows.map(row=>[row.key,airtableId('record',base,table.key,row.key)])),
   options:{},
  }])),
 }
}

export async function prepareAirtableSource(artifact:UploadedArtifact):Promise<PreparedSource> {
 let encoded:string
 try { encoded = new TextDecoder('utf-8',{fatal:true}).decode(artifact.bytes) }
 catch { throw new ImportInputError('Airtable export must be UTF-8 JSON.') }
 const pack = parse(packSchema,encoded,'file bundle')
 const schemaPath = `/v0/meta/bases/${pack.baseId}/tables`
 const rosterPath = `/v0/meta/bases/${pack.baseId}`
 const schema = parse(schemaViews,pack.responses[schemaPath],'Get base schema')
 const roster = parse(rosterSchema,pack.responses[rosterPath],'Get base collaborators')
 if(roster.id!==pack.baseId)throw new ImportInputError('Airtable roster does not identify the exported base.')
 const individual = roster.individualCollaborators ?? roster.collaborators
 if(!individual)throw new ImportInputError('Export individualCollaborators with Get base collaborators, even if both lists are empty.')

 const expected = new Set([rosterPath])
 const origin = 'https://airtable-export.invalid'
 let missingPage:string|undefined
 const source = await prepareApiSource({
  namespace:`airtable:${pack.baseId}`, metadataUrl:origin+schemaPath,
  recordsUrl:table=>`${origin}/v0/${pack.baseId}/${table}`, airtable:true,
 }, async request=>{
  const url = new URL(request.url), path = url.pathname+url.search
  if(expected.has(path))throw new ImportInputError('An Airtable response was referenced twice. Check for a repeated pagination offset.')
  expected.add(path)
  if(!Object.hasOwn(pack.responses,path)){missingPage=url.pathname;return new Response(null,{status:404})}
  return new Response(pack.responses[path],{headers:{'content-type':'application/json'}})
 }).catch(error=>{
  if(missingPage)throw new ImportInputError(`Missing Airtable response page for ${missingPage}. Follow the offset until a final page is exported.`)
  if(error instanceof ReaderError)throw new ImportInputError(`Invalid Airtable export page: ${error.code}.`)
  throw error
 })
 try{assertNoCredentials(JSON.parse(pack.responses[rosterPath]))}
 catch{throw new ImportInputError('The Airtable collaborator response contains a credential or an invalid source value.')}
 if(Object.keys(pack.responses).some(path=>!expected.has(path)))throw new ImportInputError('Airtable file has an unused response. Check the page paths and offsets.')

 const people = new Map<string,AirtablePerson>()
 const permissionOrder = permission.options
 for(const entry of [...individual.workspaceCollaborators,...individual.baseCollaborators]){
  const email = entry.email.toLowerCase(), previous = people.get(entry.userId)
  const rank = permissionOrder.indexOf(entry.permissionLevel)
  if(previous && previous.email!==email)throw new ImportInputError(`Conflicting email for Airtable collaborator ${entry.userId}.`)
  if(!previous || rank>roles.indexOf(previous.role))people.set(entry.userId,{sourceId:entry.userId,email,name:email,role:roles[rank]})
 }
 const losses:AirtableLoss[] = schema.tables.flatMap(table=>table.views.map(view=>({
  id:view.id,tableId:table.id,kind:view.type==='form'?'form':'view',
  reason:'The Airtable schema lists this definition, but Cradle does not rebuild it from the response.',
 })))
 for(const section of ['groupCollaborators','interfaces','inviteLinks'] as const){
  if(!roster[section])losses.push({kind:'not-exported',id:section,
   reason:`The roster response omits ${section}. Its size and contents are unknown.`})
 }
 if(roster.sensitivityLabel)losses.push({kind:'sensitivity-label',id:roster.sensitivityLabel.id,
  reason:`Cradle does not apply the Airtable base sensitivity label ${roster.sensitivityLabel.name}.`})
 for(const table of source.tables)for(const row of table.rows){
  if(!row.updatedAt)losses.push({kind:'modified-time',id:row.key,tableId:table.key,recordId:row.key,
   reason:'No whole-record modification time was exported. The native updated time is the import time.'})
 }
 for(const table of schema.tables)for(const field of table.fields){
  if(field.type!=='currency')continue
  const {symbol,precision}=field.options??{}
  if(symbol===undefined||precision===undefined)throw new ImportInputError(`Missing Airtable currency format for ${table.id}/${field.id}.`)
  losses.push({kind:'field-behavior',tableId:table.id,id:field.id,currencyFormat:{symbol,precision},
   reason:`Airtable currency display (${symbol}, ${precision} decimal places) is not recreated. The default number mapping keeps the exact amount without assigning a currency.`})
 }
 const addLosses=(kind:AirtableLoss['kind'],scope:string,ids:string[],reason:string)=>{
  for(const id of ids)losses.push({kind,scope,id,reason})
 }
 for(const scope of ['base','workspace'] as const){
  addLosses('group',scope,(roster.groupCollaborators?.[`${scope}Collaborators`]??[]).map(group=>group.groupId),'The response does not expand group membership. No base access was inferred.')
  addLosses('invitation',scope,(roster.inviteLinks?.[`${scope}InviteLinks`]??[]).map(invite=>invite.id),'Outstanding share/invite links are not active people. No invitation or link was created.')
 }
 for(const item of Object.values(roster.interfaces??{})){
  losses.push({kind:'interface',id:item.id,reason:'Airtable interfaces require a separate rebuild in Cradle.'})
  addLosses('interface-access',item.id,[...item.individualCollaborators?.map(person=>person.userId)??[],...item.groupCollaborators?.map(group=>group.groupId)??[],...item.inviteLinks?.map(invite=>invite.id)??[]],'Interface-only access was not widened to base access.')
 }
 for(const table of source.tables)for(const column of table.columns){
  const type = column.sourceType ?? ''
  if(['formula','rollup','multipleLookupValues','button','aiText','lastModifiedTime','createdTime',...collaboratorFields].includes(type)){
   const reason = collaboratorFields.has(type)
    ? 'The exported collaborator cell remains text. It is not a native assignment or author.'
    : 'The importer does not recreate this Airtable field behavior. Exported values are kept where supported.'
   losses.push({kind:'field-behavior',id:column.key,tableId:table.key,reason})
  }
  for(const row of table.rows){
   const cell = row.values[column.key]
   if(column.sourceType==='multipleAttachments'&&Array.isArray(cell))for(const [index,item] of cell.entries()){
    const id = item && typeof item==='object' && !Array.isArray(item) && typeof item.id==='string'?item.id:String(index+1)
    losses.push({kind:'attachment',id,tableId:table.key,recordId:row.key,fieldId:column.key,
     reason:'The export contains attachment metadata and an expiring URL, but no file bytes. Cradle made no network request.'})
   }
   if(!collaboratorFields.has(type))continue
   for(const value of Array.isArray(cell)?cell:[cell]){
    if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.id!=='string'||typeof value.name!=='string')continue
    const person = people.get(value.id)
    if(person&&person.name===person.email&&value.name.trim()&&value.name.trim().length<=200)person.name=value.name.trim()
   }
  }
 }
 source.airtable = {baseId:pack.baseId,name:roster.name,people:[...people.values()],losses}
 source.bundle.artifacts.push({
  name:`upload/${artifact.filename}`,sha256:hash(artifact.bytes),size:artifact.bytes.byteLength,
  original:{status:'available',base64:Buffer.from(artifact.bytes).toString('base64')},
 })
 return source
}
