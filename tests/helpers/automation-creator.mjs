import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {baseHttpSession} from './base-http-session.mjs'

export async function automationCreator(h) {
 const email='automation-creator@example.test',id=createUlid()
 await h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member','active',?)")
  .bind(id,email,'Warehouse creator',Date.now()).run()
 const session=await baseHttpSession(h.origin,email)
 const principalId=await h.db.prepare('SELECT principal_id FROM cradle_base_operators WHERE base_id=?').bind(id).first('principal_id')
 assert.ok(principalId)
 const collaborators=`/api/v1/records/bases/${h.appId}/collaborators`
 const roleChange=(role,version)=>({commandId:createUlid(),principalId,role,version})
 await h.request(collaborators,{method:'POST',body:roleChange('creator',0)})
 return {email,session,collaborators,roleChange}
}
