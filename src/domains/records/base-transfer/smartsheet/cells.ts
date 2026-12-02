import type { Json } from '../../../../../vendor/base/modules/import-kit/src/types'
import type { Field } from '../../contracts'
import type { Cell } from './format'
import { id } from './format'
import { ImportInputError } from '../input-error'

const strings=(values:unknown,context:string):string[]=>{
 if(!Array.isArray(values)||values.some(value=>typeof value!=='string'))throw new ImportInputError(`${context}: expected a list of text values.`)
 return values
}
function contacts(value:unknown,context:string):string[]{
 if(!Array.isArray(value))throw new ImportInputError(`${context}: multi-contact details are missing. Capture objectValue at level 2.`)
 return value.map(contact=>{
  if(!contact||typeof contact!=='object')throw new ImportInputError(`${context}: invalid contact value.`)
  return contactText(contact)
 })
}
export function contactText(contact:{name?:unknown;email?:unknown}):string{
 const name=typeof contact.name==='string'?contact.name:'',email=typeof contact.email==='string'?contact.email:''
 return name&&email&&name!==email?`${name} <${email}>`:name||email
}
export function cellValue(cell:Cell,type:string,context:string):Json{
 const structured=cell.objectValue
 const object=structured && typeof structured==='object' ? structured : undefined
 const scalar=object ? object.value : structured
 const value=cell.value??(typeof scalar==='string'||typeof scalar==='boolean'||typeof scalar==='number'?scalar:cell.displayValue??null)
 if(type==='MULTI_PICKLIST'&&value!==null&&!object)throw new ImportInputError(`${context}: multi-select details are missing. Capture objectValue at level 2.`)
 if(type==='MULTI_CONTACT_LIST'&&(object||value!==null))return contacts(object?.values,context).join('\n')
 if(type==='MULTI_PICKLIST'&&object)return strings(object.values,context)
 if(type==='CONTACT_LIST'&&object)return contactText(object)||value
 if(type==='CONTACT_LIST'&&typeof value==='string'&&cell.displayValue&&cell.displayValue!==value&&value.includes('@'))return contactText({name:cell.displayValue,email:value})
 if(type==='DATETIME'&&typeof value==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value)))return new Date(value).toISOString()
 return value
}
export function predecessors(cell:Cell,context:string):string[]{
 const values=cell.objectValue && typeof cell.objectValue==='object'?cell.objectValue.predecessors:undefined
 if(values===undefined)return []
 if(!Array.isArray(values))throw new ImportInputError(`${context}: invalid predecessor list.`)
 return values.map(value=>{
  const parsed=id.safeParse(value?.rowId)
  if(!parsed.success)throw new ImportInputError(`${context}: predecessor row ID is missing.`)
  return parsed.data
 })
}
export function nativeType(type:string,numeric:number,nonempty:number,primary:boolean):Field['type']{
 if(primary)return 'text'
 switch(type){
 case 'CHECKBOX':return 'boolean'
 case 'DATE':return 'date'
 case 'DATETIME':return 'instant'
 case 'PICKLIST':return 'select'
 case 'MULTI_PICKLIST':return 'multi_select'
 case 'TEXT_NUMBER':return numeric&&numeric===nonempty?'number':'text'
 default:return 'text'
 }
}
