import { Buffer } from 'node:buffer'
import { parseApiJson } from '../../../../../vendor/base/modules/import-kit/src/readers/numeric-lexemes'
import type { Json } from '../../../../../vendor/base/modules/import-kit/src/types'
import type { PreparedSource, SourceColumn, SourceRow, SourceTable, UploadedArtifact } from '../contracts'
import { hash, canonical } from '../format'
import { sheetEvidence } from './evidence'
import { ImportInputError } from '../input-error'
import { cellValue, contactText, nativeType, predecessors } from './cells'
import { distinct, exportSchema, type Omission, type Sheet, type Share } from './format'

const namespace='smartsheet'
const identifier=/^(id|columnId|rowId|parentId|siblingId|sheetId|userId|groupId)$/
const cellNumber=(path:readonly (string|number)[])=>path.length===7&&path[0]==='sheets'&&path[2]==='rows'&&path[4]==='cells'&&['value','objectValue'].includes(String(path[6]))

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
  const sheetPermissions=new Map<string,Share>()
  for(const [scope,response] of [['ITEM',page.item],['WORKSPACE',page.workspace]] as const){
   distinct(response.items,share=>share.id,`${sheet.id} ${scope} shares`)
   for(const share of response.items){
    if(scope==='ITEM'&&share.scope!=='ITEM')throw new ImportInputError(`${sheet.id}:${share.id}: unexpected share scope.`)
    const grant:Share={id:share.id,sheetId:sheet.id,type:share.type,scope:share.scope,accessLevel:share.accessLevel,
     ...(share.userId?{userId:share.userId}:{}),...(share.groupId?{groupId:share.groupId}:{}),...(share.email?{email:share.email}:{})}
    const previous=sheetPermissions.get(grant.id)
    if(previous&&canonical(previous)!==canonical(grant))throw new ImportInputError(`${sheet.id}:${share.id}: conflicting copies of the same share.`)
    sheetPermissions.set(grant.id,grant)
   }
  }
  permissions.push(...sheetPermissions.values())
  return adaptSheet(sheet,index,sheetsById,artifact,parsed.context.numericLexemes,omissions)
 })
 const people=users.data.map(user=>({id:user.id,email:user.email,status:user.status,
  ...(user.seatType==='PROVISIONAL_MEMBER'||user.provisionalExpirationDate?{provisional:true}:{}),
  ...(user.isInternal===false||user.seatType==='GUEST'?{external:true}:{}),name:user.name?.trim()||[user.firstName,user.lastName].filter(Boolean).join(' ').trim()||user.email}))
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
 const relation=(key:string,label:string,target:string,cardinality:'one'|'many')=>{
  if(!relationColumns.has(key))relationColumns.set(key,{key,label,sourceType:'multipleRecordLinks',relationTableKey:target,cardinality})
  return key
 }
 const displays=new Map<string,SourceColumn>()
 omissions.push(...sheetEvidence(sheet))
 if(sheet.readOnly)omit('readOnlySheets',sheetId,'The source sheet is read-only. Writable and commenter shares cannot transfer.')
 else if(sheet.locked===true)omit('sheetLocks',sheetId,'Smartsheet sheet locking does not transfer.')
 for(const field of sheet.summary?.fields??[])omit('summaryFields',field.id,'Sheet summary fields are retained in the source without a native summary field.')
 for(const ref of sheet.crossSheetReferences??[])omit('crossSheetReferences',ref.id??ref.name,'Cross-sheet formula ranges have no native range mapping.')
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
  if(row.parentId)values[relation('source-parent','Smartsheet parent',sheetId,'one')]=[row.parentId]
  if(row.locked===true)omit('rowLocks',row.id,'Smartsheet row locking does not transfer.',row.id)
  distinct(row.cells,cell=>cell.columnId,`${context} cells`)
  for(const [cellIndex,cell] of row.cells.entries()){
   const column=definitions.get(cell.columnId)
   if(!column)throw new ImportInputError(`${context}: cell references unknown column ${cell.columnId}.`)
   const coordinate=`${context}:${column.id}`,value=cellValue(cell,column.type,coordinate)
   if(value!==null&&value!=='')valueCounts.set(column.id,(valueCounts.get(column.id)??0)+1)
   const cellPointer=`${pointer}/cells/${cellIndex}`
   const valuePointer=cell.value!=null?`${cellPointer}/value`:`${cellPointer}/objectValue`
   const lexeme=numbers[valuePointer]
   if(lexeme!==undefined&&cell.displayValue!==undefined&&cell.displayValue!==lexeme){
    const key='display-'+column.id
    displays.set(key,{key,label:`${column.title} · Smartsheet display`,mappedType:'text',typedNulls:true})
    values[key]=cell.displayValue
   }
   if(cell.objectValue&&typeof cell.objectValue==='object'&&value===null&&column.type!=='PREDECESSOR')
    omit('structuredCells',coordinate,'Structured cell has no scalar destination value. The original object is retained in the source.',row.id)
   if(lexeme!==undefined){numericCounts.set(column.id,(numericCounts.get(column.id)??0)+1);numericOrigins[column.id]={lexeme,pointer:valuePointer}}
   values[column.id]=value
   if(cell.formula&&!column.formula)omit('formulas',coordinate,'Formula retained as source evidence; its last computed value was captured.',row.id)
   if(cell.hyperlink)omit('hyperlinks',coordinate,'Cell text is preserved; hyperlink behavior and the original URL remain in the source.',row.id)
   if(cell.image)omit('cellImages',coordinate,'Cell image metadata is retained; image bytes are unavailable.',row.id)
   if(cell.linkInFromCell){
    const link=cell.linkInFromCell,target=link.sheetId?sheets.get(link.sheetId):undefined
    if(link.sheetId&&link.rowId&&link.columnId&&target?.columns.some(candidate=>candidate.id===link.columnId)&&target.rows.some(candidate=>candidate.id===link.rowId)&&(!link.status||link.status==='OK')) {
     values[relation(`cell-link-${column.id}-${link.sheetId}`,`${column.title} · Smartsheet link to ${target.name}`,link.sheetId,'one')]=[link.rowId]
     omit('liveCellSync',coordinate,'Linked record and last cell value are carried. Live cell-to-cell synchronization is unavailable.',row.id)
    }else omit('cellLinks',coordinate,`Target row or column is missing from the export, or Smartsheet marked the link ${link.status??'unavailable'}.`,row.id)
   }
   for(const [outIndex,out] of (cell.linksOutToCells??[]).entries()){
    const inbound=out.sheetId?sheets.get(out.sheetId)?.rows.find(r=>r.id===out.rowId)?.cells.find(c=>c.columnId===out.columnId)?.linkInFromCell:undefined
    if(inbound?.sheetId!==sheetId||inbound.rowId!==row.id||inbound.columnId!==column.id)
     omit('outboundCellLinks',coordinate+':out:'+outIndex,'The receiving cell did not supply a matching inbound link in this capture.',row.id)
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
  {key:'source-modified-by',label:'Smartsheet modified by',mappedType:'text'},...displays.values(),...relationColumns.values(),
 ],rows:sourceRows.sort((left,right)=>left.location.row!-right.location.row!)}
}
