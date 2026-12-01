import { recordButtonAction } from '../record-button'
import type { EntitySchema } from '../contracts'
import type { BaseRole } from './base-role'
import { ownerRules } from './authority.server'
export function roleRules(principalId:string,role:BaseRole,schemas:EntitySchema[]){
 const records=['record.create','record.patch',recordButtonAction,'approval-queue.run','record.delete','record.bulk-preview','record.bulk-commit','record.undo','import.preview','import.commit','form.submit','source.stage','upload.begin','upload.complete']
 const views=['view.save','view.delete','view.restore','view.preview']
 const comments=['comment.add','comment.edit','comment.delete','comment.redact']
 const actions=new Set([...views,'comment.redact',...(role!=='read-only'?comments:[]),...(['owner','creator','editor'].includes(role)?records:[]),...(['owner','creator'].includes(role)?['release.adopt','form.save']:[])])
 return ownerRules(principalId,schemas).map(rule=>({...rule,actions:rule.actions.filter(action=>actions.has(action)),writableFields:['owner','creator','editor'].includes(role)?rule.writableFields:[]}))
}
