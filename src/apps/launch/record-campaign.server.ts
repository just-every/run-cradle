import type {Ref} from '../../contracts/primitives'
import {LAUNCH_APP_ID,launchEntities} from './contracts'
import {launchTables} from './descriptors.server'

/** Keep record notices attached to their campaign through archive and erasure. */
export async function launchRecordCampaign(db:D1Database,subject:Ref){
 if(subject.appId!==LAUNCH_APP_ID)return null
 if(subject.entityId===launchEntities.campaign)return subject.recordId
 const kind=(['deliverable','milestone','risk','decision'] as const).find(kind=>launchEntities[kind]===subject.entityId)
 return kind?(await db.prepare(`SELECT campaign_id FROM ${launchTables[kind]} WHERE id=?`).bind(subject.recordId).first<{campaign_id:string}>())?.campaign_id??null:null
}
