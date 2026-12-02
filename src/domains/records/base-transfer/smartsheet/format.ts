import { z } from 'zod'
import { ImportInputError } from '../input-error'

// Smartsheet returns JSON integer IDs. The reader keeps their decimal lexemes.
export const id = z.string().regex(/^[1-9][0-9]{0,19}$/)
const instant = z.iso.datetime({offset:true}).transform(value=>new Date(value).toISOString())
const contact = z.looseObject({name:z.string().optional(),email:z.string().optional()})
const cell = z.looseObject({
 columnId:id, value:z.union([z.string(),z.number(),z.boolean(),z.null()]).optional(), displayValue:z.string().optional(),
 formula:z.string().optional(), objectValue:z.record(z.string(),z.unknown()).nullable().optional(),
 hyperlink:z.looseObject({url:z.string().optional()}).nullable().optional(),
 linkInFromCell:z.looseObject({sheetId:id,rowId:id,columnId:id,status:z.string().optional()}).nullable().optional(),
})
const attachment = z.looseObject({id})
const discussion = z.looseObject({id,comments:z.array(z.looseObject({id,attachments:z.array(attachment).optional()})).optional(),commentCount:z.number().int().nonnegative().optional(),commentAttachments:z.array(attachment).optional()})
const row = z.looseObject({
 id,rowNumber:z.number().int().positive(),parentId:id.nullish(),createdAt:instant,modifiedAt:instant,
 createdBy:contact.optional(),modifiedBy:contact.optional(),cells:z.array(cell),attachments:z.array(attachment).optional(),
 discussions:z.array(discussion).optional(),
})
const sheet = z.looseObject({
 id,name:z.string().trim().min(1).max(120),totalRowCount:z.number().int().nonnegative(),
 columns:z.array(z.looseObject({id,title:z.string().min(1),type:z.string().min(1),primary:z.boolean().optional(),options:z.array(z.string()).optional(),formula:z.string().optional()})).min(1).max(80),
 rows:z.array(row).max(10000),attachments:z.array(attachment).optional(),discussions:z.array(discussion).optional(),
})
const user = z.looseObject({id,email:z.email().max(254).transform(value=>value.toLowerCase()),name:z.string().max(200).optional(),firstName:z.string().optional(),lastName:z.string().optional(),status:z.string().min(1)})
const share = z.looseObject({id:z.string().min(1),userId:id.optional(),groupId:id.optional(),email:z.email().transform(value=>value.toLowerCase()).optional(),type:z.enum(['USER','GROUP']),accessLevel:z.string(),scope:z.enum(['ITEM','WORKSPACE'])})
const sharesPage = z.looseObject({items:z.array(share),lastKey:z.string().optional()})
export const exportSchema = z.object({
 sheets:z.array(sheet).min(1).max(20),
 users:z.looseObject({totalCount:z.number().int().nonnegative(),pageNumber:z.literal(1),totalPages:z.number().int().min(0).max(1),data:z.array(user)}),
 shares:z.record(id,z.object({item:sharesPage,workspace:sharesPage}).strict()),
}).strict()
export type Sheet=z.infer<typeof sheet>
export type Row=z.infer<typeof row>
export type Cell=z.infer<typeof cell>
export type Person={id:string;email:string;name:string;status:string}
export type Share={id:string;sheetId:string;userId?:string;email?:string;type:'USER'|'GROUP';accessLevel:string;scope:'ITEM'|'WORKSPACE'}
export type Omission={kind:string;id:string;count?:number;sheetId?:string;rowId?:string;reason:string}
export type SmartsheetSource={people:Person[];shares:Share[];omissions:Omission[]}
export const smartsheetFilename=(name:string)=>name.toLowerCase().endsWith('.smartsheet.json')

export function distinct<T>(items:T[],key:(item:T)=>string,context:string){
 const result=new Map<string,T>()
 for(const item of items){const identity=key(item);if(result.has(identity))throw new ImportInputError(`${context}: duplicate identity ${identity}.`);result.set(identity,item)}
 return result
}
