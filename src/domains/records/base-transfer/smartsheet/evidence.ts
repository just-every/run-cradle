import {ImportInputError} from '../input-error'
import type {Omission, Sheet} from './format'

/** A sheet can list the same thread or attachment as its parent row. Combine
 * comment bodies and attachment IDs before comparing with the declared count. */
export function sheetEvidence(sheet:Sheet):Omission[] {
 const omissions:Omission[]=[]
 const attachments=new Set<string>()
 const threads=new Map<string,{count?:number;comments:Set<string>;rowId?:string}>()
 function omit(kind:string,id:string,reason:string,rowId?:string,count?:number){
  omissions.push({kind,id,reason,sheetId:sheet.id,...(rowId?{rowId}:{}),...(count?{count}:{})})
 }
 function attachment(id:string,rowId?:string){
  if(attachments.has(id))return
  attachments.add(id)
  omit('attachments',id,'API response has attachment metadata; no bytes or private links are retrieved.',rowId)
 }
 function collect(item:Pick<Sheet,'attachments'|'discussions'>,rowId?:string){
  for(const file of item.attachments??[])attachment(file.id,rowId)
  for(const thread of item.discussions??[]){
   const merged=threads.get(thread.id)??{comments:new Set<string>()}
   if(merged.rowId&&rowId&&merged.rowId!==rowId)throw new ImportInputError(`${thread.id}: conflicting parent rows.`)
   if(merged.count!==undefined&&thread.commentCount!==undefined&&merged.count!==thread.commentCount)
    throw new ImportInputError(`${thread.id}: conflicting comment counts.`)
   merged.rowId??=rowId
   merged.count??=thread.commentCount
   threads.set(thread.id,merged)
   for(const comment of thread.comments??[]){
    merged.comments.add(comment.id)
    for(const file of comment.attachments??[])attachment(file.id,rowId)
   }
   for(const file of thread.commentAttachments??[])attachment(file.id,rowId)
  }
 }
 for(const row of sheet.rows)collect(row,row.id)
 collect(sheet)
 for(const [id,thread] of threads){
  omit('discussions',id,'Smartsheet discussion threads have no native mapping.',thread.rowId)
  for(const comment of thread.comments)omit('comments',comment,'Original comment retained in the export; native thread and author were not recreated.',thread.rowId)
  const missing=(thread.count??thread.comments.size)-thread.comments.size
  if(missing<0)throw new ImportInputError(`${sheet.id}:${id}: discussion has more comments than its declared count.`)
  if(missing)omit('comments',id,'Smartsheet supplied the thread count but omitted these comment bodies and IDs from the capture.',thread.rowId,missing)
 }
 return omissions
}
