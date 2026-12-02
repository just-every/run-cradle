import { Buffer } from 'node:buffer'
import { parseApiJson } from '../../../../../vendor/base/modules/import-kit/src/readers/numeric-lexemes'
import type { Json } from '../../../../../vendor/base/modules/import-kit/src/types'
import type { PreparedSource, SourceColumn, SourceRow, SourceTable, UploadedArtifact } from '../contracts'
import { hash } from '../format'
import { ImportInputError } from '../input-error'
import { cellValue, contactText, nativeType, predecessors } from './cells'
import { distinct, exportSchema, type Omission, type Sheet, type Share } from './format'

const namespace='smartsheet'
const identifier=/^(id|columnId|rowId|parentId|siblingId|sheetId|userId|groupId)$/
const cellNumber=(path:readonly (string|number)[])=>path.length===7&&path[0]==='sheets'&&path[2]==='rows'&&path[4]==='cells'&&path[6]==='value'

export function prepareSmartsheetSource(file:UploadedArtifact):PreparedSource {
 let parsed:ReturnType<typeof parseApiJson>
 const artifact=file.filename,location={artifact,row:1}
 try{
  parsed=parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(file.bytes),location,[],{
   namespace,url:'https://example.com/',parsePage:()=>({records:[]}),
   preserveNumberLexeme:path=>identifier.test(String(path.at(-1)))||cellNumber(path),
  })
 }catch(error){throw new ImportInputError(`Invalid Smartsheet JSON: ${error instanceof Error?error.message:'invalid export'}`)}
 const checked=exportSchema.safeParse(parsed.value)
 if(!checked.success)throw new ImportInputError(`Invalid Smartsheet export at ${checked.error.issues[0].path.join('.')}: ${checked.error.issues[0].message}`)
 const {sheets,users,shares}=checked.data,omissions:Omission[]=[],permissions:Share[]=[]
 const sheetsById=distinct(sheets,sheet=>sheet.id,'Sheets')
 distinct(sheets,sheet=>sheet.name.toLowerCase(),'Sheet names')
 distinct(users.data,user=>user.id,'Users')
 distinct(users.data,user=>user.email,'User emails')
 if(users.totalCount!==users.data.length)throw new ImportInputError('User roster is incomplete: totalCount must match data length.')
 if(Object.keys(shares).length!==sheets.length)throw new ImportInputError('Capture ITEM and WORKSPACE share responses for every sheet.')
 const tables=sheets.map((sheet,index)=>{
  const page=shares[sheet.id]
  if(!page||page.item.lastKey||page.workspace.lastKey)throw new ImportInputError(`${sheet.id}: missing or incomplete Smartsheet share list.`)
  for(const [scope,response] of [['ITEM',page.item],['WORKSPACE',page.workspace]] as const){
   distinct(response.items,share=>share.id,`${sheet.id} ${scope} shares`)
   for(const share of response.items){
    if(share.scope!==scope)throw new ImportInputError(`${sheet.id}:${share.id}: unexpected share scope.`)
    permissions.push({...share,sheetId:sheet.id})
   }
  }
  return adaptSheet(sheet,index,sheetsById,artifact,parsed.context.numericLexemes,omissions)
 })
 const people=users.data.map(user=>({id:user.id,email:user.email,status:user.status,name:user.name?.trim()||[user.firstName,user.lastName].filter(Boolean).join(' ').trim()||user.email}))
 return {format:'api',namespace,tables,smartsheet:{people,shares:permissions,omissions},bundle:{records:[],diagnostics:[],artifacts:[
  {name:artifact,sha256:hash(file.bytes),size:file.bytes.byteLength,original:{status:'available',base64:Buffer.from(file.bytes).toString('base64')}},
 ]}}
}

function adaptSheet(sheet:Sheet,index:number,sheets:Map<string,Sheet>,artifact:string,numbers:Readonly<Record<string,string>>,omissions:Omission[]):SourceTable {
 const {id:sheetId,columns,rows}=sheet,definitions=distinct(columns,column=>column.id,`${sheetId} columns`)
 const primaries=columns.filter(column=>column.primary)
 if(primaries.length!==1)throw new ImportInputError(`${sheetId}: expected one primary column.`)
 if(sheet.totalRowCount!==rows.length)throw new ImportInputError(`${sheetId}: totalRowCount does not match rows length.`)
 distinct(rows,row=>row.id,`${sheetId} rows`)
 distinct(rows,row=>String(row.rowNumber),`${sheetId} row numbers`)
 const primaryColumnKey=primaries[0].id,relationColumns=new Map<string,SourceColumn>(),numericCounts=new Map<string,number>(),valueCounts=new Map<string,number>()
 const omit=(kind:string,id:string,reason:string,rowId?:string)=>omissions.push({kind,id,sheetId,...(rowId?{rowId}:{}),reason})
 const attachments=new Set<string>(),threads=new Set<string>(),comments=new Set<string>()
 const evidence=(item:Pick<Sheet,'attachments'|'discussions'>,rowId?:string)=>{
  const attachment=(id:string)=>{if(!attachments.has(id))omit('attachments',id,'API response has attachment metadata; no bytes or private links are retrieved.',rowId);attachments.add(id)}
  for(const file of item.attachments??[])attachment(file.id)
  for(const thread of item.discussions??[]){
   if(threads.has(thread.id))continue
   threads.add(thread.id);omit('discussions',thread.id,'Smartsheet discussion threads have no native mapping.',rowId)
   for(const comment of thread.comments??[]){
    if(!comments.has(comment.id))omit('comments',comment.id,'Original comment retained in the export; native thread and author were not recreated.',rowId)
    comments.add(comment.id)
    for(const file of comment.attachments??[])attachment(file.id)
   }
   for(const file of thread.commentAttachments??[])attachment(file.id)
   const received=thread.comments?.length??0,missing=(thread.commentCount??received)-received
   if(missing<0)throw new ImportInputError(`${sheetId}:${thread.id}: discussion has more comments than its declared count.`)
   if(missing)omissions.push({kind:'comments',id:thread.id,sheetId,...(rowId?{rowId}:{}),count:missing,
    reason:'Smartsheet supplied the thread count but omitted these comment bodies and IDs from the capture.'})
  }
 }
 const relation=(key:string,label:string,target:string,cardinality:'one'|'many')=>{
  if(!relationColumns.has(key))relationColumns.set(key,{key,label,sourceType:'multipleRecordLinks',relationTableKey:target,cardinality})
  return key
 }
 evidence(sheet)
 if(sheet.locked===true)omit('sheetLocks',sheetId,'Smartsheet sheet locking does not transfer.')
 for(const column of columns){
  if(column.formula)omit('formulas',column.id,'Column formula retained as source evidence. Computed cell values are imported without formula execution.')
  if(column.locked===true)omit('columnLocks',column.id,'Smartsheet column locking does not transfer.')
  if(['CONTACT_LIST','MULTI_CONTACT_LIST'].includes(column.type))omit('contactFieldBindings',column.id,'Contact names and addresses are carried as text; native People field links are not bound.')
 }
 if(rows.some(row=>row.createdBy||row.modifiedBy))omit('writerFieldBindings',sheetId,'Original writers are carried as text fields; native history is not attributed to those people.')
 const sourceRows=rows.map((row,rowIndex):SourceRow=>{
  const values:Record<string,Json>={'source-row-order':String(row.rowNumber),'source-created-by':contactText(row.createdBy??{}),'source-modified-by':contactText(row.modifiedBy??{})}
  const numericOrigins:NonNullable<SourceRow['numericOrigins']>={},pointer=`/sheets/${index}/rows/${rowIndex}`,location={artifact,row:row.rowNumber,pointer}
  const context=`${sheetId}:${row.id}`
  evidence(row,row.id)
  if(row.parentId)values[relation('source-parent','Smartsheet parent',sheetId,'one')]=[row.parentId]
  if(row.locked===true)omit('rowLocks',row.id,'Smartsheet row locking does not transfer.',row.id)
  distinct(row.cells,cell=>cell.columnId,`${context} cells`)
  for(const [cellIndex,cell] of row.cells.entries()){
   const column=definitions.get(cell.columnId)
   if(!column)throw new ImportInputError(`${context}: cell references unknown column ${cell.columnId}.`)
   const coordinate=`${context}:${column.id}`,value=cellValue(cell,column.type,coordinate)
   if(value!==null&&value!=='')valueCounts.set(column.id,(valueCounts.get(column.id)??0)+1)
   const valuePointer=`${pointer}/cells/${cellIndex}/value`,lexeme=numbers[valuePointer]
   if(lexeme!==undefined){numericCounts.set(column.id,(numericCounts.get(column.id)??0)+1);numericOrigins[column.id]={lexeme,pointer:valuePointer}}
   values[column.id]=value
   if(cell.formula&&!column.formula)omit('formulas',coordinate,'Formula retained as source evidence; its last computed value was captured.',row.id)
   if(cell.hyperlink)omit('hyperlinks',coordinate,'Cell text is preserved; hyperlink behavior and the original URL remain in the source.',row.id)
   if(cell.image)omit('cellImages',coordinate,'Cell image metadata is retained; image bytes are unavailable.',row.id)
   if(cell.linkInFromCell){
    const link=cell.linkInFromCell,target=sheets.get(link.sheetId)
    if(target?.columns.some(candidate=>candidate.id===link.columnId)&&target.rows.some(candidate=>candidate.id===link.rowId)&&(!link.status||link.status==='OK')) {
     values[relation(`cell-link-${column.id}-${link.sheetId}`,`${column.title} · Smartsheet link to ${target.name}`,link.sheetId,'one')]=[link.rowId]
     omit('liveCellSync',coordinate,'Linked record and last cell value are carried. Live cell-to-cell synchronization is unavailable.',row.id)
    }else omit('cellLinks',coordinate,`Target row or column is missing from the export, or Smartsheet marked the link ${link.status??'unavailable'}.`,row.id)
   }
   if(column.type==='PREDECESSOR'){
    const refs=predecessors(cell,coordinate)
    if(refs.length){
     values[relation(`predecessor-${column.id}`,`${column.title} · dependency records`,sheetId,'many')]=[...new Set(refs)]
     omit('dependencyScheduling',coordinate,'Dependency records and the original cell text are carried; Smartsheet scheduling rules are not executed.',row.id)
    }else if(value!==null&&value!=='')omit('dependencyScheduling',coordinate,'Predecessor text is carried; no structured dependency was available.',row.id)
   }
  }
  return {key:row.id,values,numericOrigins,location,createdAt:row.createdAt,updatedAt:row.modifiedAt}
 })
 const mapped=columns.map(column=>({
  key:column.id,label:column.title,mappedType:nativeType(column.type,numericCounts.get(column.id)??0,valueCounts.get(column.id)??0,column.id===primaryColumnKey),typedNulls:true,
  ...(column.options?{options:column.options}:{}),
 }))
 return {key:sheetId,label:sheet.name,primaryColumnKey,columns:[...mapped,
  {key:'source-row-order',label:'Smartsheet row number',mappedType:'number'},
  {key:'source-created-by',label:'Smartsheet created by',mappedType:'text'},
  {key:'source-modified-by',label:'Smartsheet modified by',mappedType:'text'},...relationColumns.values(),
 ],rows:sourceRows.sort((left,right)=>left.location.row!-right.location.row!)}
}
