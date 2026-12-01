import type {RequestContext} from '../authority/ports'
import type {ChannelEffects} from './ports'
import {deliveries} from './tables.server'
import {trustedPredicate} from '../admission/sql.server'
import {deliveryTime} from './clock'
import {watchNoticeRows} from './watch-inbox.server'

export async function prepareChannelReschedule(
 db:D1Database,ctx:RequestContext,settings:{timezone:string;start:string;end:string},
 recipient?:{id:string;timezone:string|null;mutedKinds:string[];watchOnly?:boolean},
):Promise<ChannelEffects>{
 const where=`d.state IN ('held','queued') AND d.run_id IS NULL
  ${recipient?'AND d.operator_id=?':''} ${recipient?.watchOnly?`AND ${watchNoticeRows}`:''}`
 const args=recipient?[recipient.id]:[]
 const rows=await db.prepare(`SELECT d.id,d.version,d.kind,d.state,p.timezone,p.muted_json,p.version AS preference_version,d.operator_id
  FROM channel_deliveries d LEFT JOIN channel_preferences p ON p.operator_id=d.operator_id WHERE ${where}`).bind(...args)
  .all<{id:string;version:number;kind:string;state:string;timezone:string|null;muted_json:string|null;preference_version:number|null;operator_id:string}>()
 const effects:ChannelEffects={guards:[trustedPredicate(`(SELECT count(*) FROM channel_deliveries d WHERE ${where})=?`,[...args,rows.results.length])],mutations:[]}
 const now=Date.parse(ctx.now)
 for(const row of rows.results){
  const muted=recipient?.mutedKinds??JSON.parse(row.muted_json??'[]') as string[]
  const zone=recipient?(recipient.timezone??settings.timezone):(row.timezone??settings.timezone)
  const due=deliveryTime(now,zone,settings.start,settings.end,['decision-assigned','critical-risk-escalated','outage','weekly-digest'].includes(row.kind))
  const state=muted.includes(row.kind)?'muted':due>now?'held':'queued'
  if(!recipient)effects.guards.push(trustedPredicate(row.preference_version===null?'NOT EXISTS(SELECT 1 FROM channel_preferences WHERE operator_id=?)':'EXISTS(SELECT 1 FROM channel_preferences WHERE operator_id=? AND version=?)',row.preference_version===null?[row.operator_id]:[row.operator_id,row.preference_version]))
  effects.mutations.push({kind:'update',table:deliveries,set:{due_at:due,state,version:row.version+1,updated_at:now},
   where:trustedPredicate("id=? AND version=? AND state IN ('held','queued') AND run_id IS NULL",[row.id,row.version]),expectedRows:1})
 }
 return effects
}
