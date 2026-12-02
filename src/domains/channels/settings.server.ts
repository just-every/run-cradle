import {launchVersionDependencies} from '../../apps/launch/version-dependencies.server'
import {tables as launchTables} from '../../apps/launch/storage.server'
import {LAUNCH_APP_ID,launchEntities} from '../../apps/launch/contracts'
import {prepareChannelReschedule} from './reschedule.server'
import {CHANNEL_ENTITIES} from './setup.server'
import type { AuthorityPermit, RequestContext, PolicyPort } from '../authority/ports'
import type { AdmissionPlan } from '../admission/ports'
import type { ConfigurationEvidence, WorkspaceChanges, Preferences } from './contracts'
import { registerTable, trustedPredicate } from '../admission/sql.server'
import { canonicalHash } from '../admission/canonical'
import { AdmissionError } from '../admission/errors'
import { preferences } from './tables.server'
import { workspaceChanges, preferenceInput } from './validators'
import { watchInboxPermit } from './watch-inbox.server'
import { isWatchNotice } from './watch-projection.server'
const settings=registerTable('workspace_settings',['id','version','updated_at','workspace_name','timezone','currency','quiet_hours_start','quiet_hours_end','ai_enabled','ai_daily_ceiling'])
const workspace=registerTable('workspace',['id','version','updated_at','name','timezone','currency'])
export const CHANNEL_APP='00000000000000000000000700'
type SettingsRow={id:string;version:number;updated_at:number;workspace_name:string;timezone:string;currency:string;quiet_hours_start:string;quiet_hours_end:string;ai_enabled:number;ai_daily_ceiling:number}
export type SettingsDependencies={db:D1Database;policy:PolicyPort;configuration(ctx:RequestContext):Promise<ConfigurationEvidence>}
export function createChannelSettings(d:SettingsDependencies){
 const actor=(ctx:RequestContext)=>{if(ctx.principal.kind!=='human'||!ctx.principal.humanId)throw new AdmissionError('forbidden','Personal settings require a current human session');return ctx.principal.humanId}
 const active=(id:string)=>trustedPredicate('EXISTS(SELECT 1 FROM operators WHERE id=? AND active=1)',[id])
 async function row(){const r=await d.db.prepare('SELECT * FROM workspace_settings ORDER BY id LIMIT 1').first<SettingsRow>();if(!r)throw new AdmissionError('unconfigured','Workspace name, IANA timezone and currency are required');return r}
 async function prefs(ctx:RequestContext):Promise<Preferences>{const id=actor(ctx);const p=await d.db.prepare('SELECT * FROM channel_preferences WHERE operator_id=?').bind(id).first<{version:number;timezone:string|null;muted_json:string;digest_enabled:number|null;progress_enabled:number;updated_at:number}>();return {id,version:p?.version??0,timezone:p?.timezone??null,mutedKinds:JSON.parse(p?.muted_json??'[]'),digestEnabled:p?.digest_enabled==null?null:Boolean(p.digest_enabled),progressEnabled:Boolean(p?.progress_enabled),updatedAt:p?new Date(p.updated_at).toISOString():null}}
 async function get(ctx:RequestContext){await d.policy.authorize(ctx,{appId:CHANNEL_APP,action:'settings.read',expected:[],cost:[],inputHash:''});const s=await row(),evidence=await d.configuration(ctx),readiness=await d.db.prepare("SELECT version,trigger_config_json FROM automations WHERE shipped_key='launch-readiness'").first<{version:number;trigger_config_json:string}>(),config=readiness?JSON.parse(readiness.trigger_config_json):null;return {readinessVersion:readiness?.version??null,readinessLeadDays:config?.leadDays??5,readinessHour:config?.hour??8,id:s.id,version:s.version,workspaceName:s.workspace_name,timezone:s.timezone,currency:s.currency,quietHours:{start:s.quiet_hours_start,end:s.quiet_hours_end},aiEnabled:Boolean(s.ai_enabled),aiDailyCeiling:s.ai_daily_ceiling,preferences:await prefs(ctx),...evidence}}
 async function plan<T>(ctx:RequestContext,commandId:string,action:string,input:unknown,result:T,watchOnly=false):Promise<AdmissionPlan<T>>{
  const id=actor(ctx),hash=await canonicalHash(input),personal=action==='preferences.update'
  const current=personal?await d.db.prepare('SELECT version FROM operators WHERE id=?').bind(id).first<{version:number}>():null
  let permit: AuthorityPermit
  try {
   permit=await d.policy.authorize(ctx,{appId:CHANNEL_APP,action,expected:personal?[{ref:{appId:CHANNEL_APP,entityId:CHANNEL_ENTITIES.personal,recordId:id},version:current?.version??0}]:[],cost:[],inputHash:hash,commandId})
  } catch (error) {
   if (!watchOnly || !(error instanceof Error && 'code' in error && error.code==='forbidden')) throw error
   const watchPermit=await watchInboxPermit(d.db,ctx,action)
   if (!watchPermit) throw error
   permit=watchPermit
  }
  return {commandId,action,appId:CHANNEL_APP,canonicalInputHash:hash,permit,guards:[active(id)],mutations:[],audit:[{action,subject:null,changes:[],sourceIds:[],personalContentRefs:[]}],events:[],outbox:[],committedResult:result}
 }
 async function update(ctx:RequestContext,commandId:string,version:number,raw:WorkspaceChanges){const changes=workspaceChanges.parse(raw),s=await row();if(s.version!==version)throw new AdmissionError('version_conflict',`Settings have current version ${s.version}`,s.version)
  if(changes.aiEnabled){const c=await d.configuration(ctx);const ai=c.capabilities.find(c=>c.id==='ai.provider.v1');if(!ai||ai.state!=='ready')throw new AdmissionError('unconfigured',`AI cannot be enabled: ${ai?.missing.join(', ')||ai?.reason||'ai.provider.v1'}`)}
  const p=await plan(ctx,commandId,'settings.update',{version,changes},{id:s.id,version:version+1,...changes}),map:Record<string,string>={workspaceName:'workspace_name',timezone:'timezone',currency:'currency',quietHoursStart:'quiet_hours_start',quietHoursEnd:'quiet_hours_end',aiEnabled:'ai_enabled',aiDailyCeiling:'ai_daily_ceiling'},set:Record<string,string|number|null>={version:version+1,updated_at:Date.parse(ctx.now)}
  for(const [key,value]of Object.entries(changes))if(map[key])set[map[key]!]=typeof value==='boolean'?Number(value):value
  p.versionDependencies=[{label:'Settings',version,async current(){await d.policy.authorize(ctx,{appId:CHANNEL_APP,action:'settings.read',expected:[],cost:[],inputHash:''});return (await row()).version}}]
  p.mutations=[{kind:'update',table:settings,set,where:trustedPredicate('id=? AND version=?',[s.id,version]),expectedRows:1}]
  const w=await d.db.prepare("SELECT version FROM workspace WHERE id='workspace'").first<{version:number}>();if(!w)throw new AdmissionError('unconfigured','Workspace is missing')
  if(changes.workspaceName!==undefined||changes.timezone!==undefined||changes.currency!==undefined){const ws:Record<string,string|number>={updated_at:Date.parse(ctx.now),version:w.version+1};if(changes.workspaceName!==undefined)ws.name=changes.workspaceName;if(changes.timezone!==undefined)ws.timezone=changes.timezone;if(changes.currency!==undefined)ws.currency=changes.currency;p.mutations=[...p.mutations,{kind:'update',table:workspace,set:ws,where:trustedPredicate("id='workspace' AND version=?",[w.version]),expectedRows:1}]}
  if(changes.timezone!==undefined||changes.quietHoursStart!==undefined||changes.quietHoursEnd!==undefined){const effect=await prepareChannelReschedule(d.db,ctx,{timezone:changes.timezone??s.timezone,start:changes.quietHoursStart??s.quiet_hours_start,end:changes.quietHoursEnd??s.quiet_hours_end});p.guards=[...p.guards,...effect.guards];p.mutations=[...p.mutations,...effect.mutations]}
  if(changes.readinessHour!==undefined||changes.readinessLeadDays!==undefined){
   const automation=await d.db.prepare("SELECT id,version,definition_version,trigger_config_json FROM automations WHERE shipped_key='launch-readiness'").first<{id:string;version:number;definition_version:number;trigger_config_json:string}>();if(!automation)throw new AdmissionError('unconfigured','Launch readiness is not installed')
   if(changes.readinessVersion!==automation.version)throw new AdmissionError('version_conflict',`Readiness automation has current version ${automation.version}`,automation.version)
   p.versionDependencies=[...p.versionDependencies??[],...launchVersionDependencies({db:d.db,policy:d.policy,integration:{}},ctx,[{ref:{appId:LAUNCH_APP_ID,entityId:launchEntities.automation,recordId:automation.id},version:automation.version}])]
   const authority=await d.policy.authorize(ctx,{appId:LAUNCH_APP_ID,action:'launch.automation.save',expected:[{ref:{appId:LAUNCH_APP_ID,entityId:launchEntities.automation,recordId:automation.id},version:automation.version}],cost:[],inputHash:p.canonicalInputHash,commandId})
   p.committedResult.readinessVersion=automation.version+1
   const config=JSON.parse(automation.trigger_config_json);if(changes.readinessHour!==undefined)config.hour=changes.readinessHour;if(changes.readinessLeadDays!==undefined)config.leadDays=changes.readinessLeadDays
   p.guards=[...p.guards,...authority.guards];p.mutations=[...p.mutations,{kind:'update',table:launchTables.automation,set:{trigger_config_json:JSON.stringify(config),version:automation.version+1,definition_version:automation.definition_version+1,updated_at:Date.parse(ctx.now)},where:trustedPredicate('id=? AND version=?',[automation.id,automation.version]),expectedRows:1}]
  }
  p.events=[{name:'settings.changed',version:1,subject:null,payload:{settingsId:s.id,version:version+1,currencySemantics:'relabel-no-conversion'},causeRunIds:[]}];return p
 }
 async function updatePreferences(ctx:RequestContext,commandId:string,version:number,raw:unknown):Promise<AdmissionPlan<Preferences>>{
  const input=preferenceInput.parse(raw),old=await prefs(ctx)
  if(old.version!==version)throw new AdmissionError('version_conflict',`Preferences have current version ${old.version}`,old.version)
  const otherKinds=(kinds:string[])=>JSON.stringify(kinds.filter(kind=>!isWatchNotice(kind)).sort())
  const onlyWatchChanges=input.timezone===old.timezone && input.digestEnabled===old.digestEnabled && input.progressEnabled===old.progressEnabled
   && otherKinds(input.mutedKinds)===otherKinds(old.mutedKinds)
  const next={...old,...input,version:version+1,updatedAt:ctx.now}
  const p=await plan(ctx,commandId,'preferences.update',{version,preferences:input},next,onlyWatchChanges)
  const set={version:version+1,updated_at:Date.parse(ctx.now),timezone:input.timezone,muted_json:JSON.stringify(input.mutedKinds),digest_enabled:input.digestEnabled===null?null:Number(input.digestEnabled),progress_enabled:Number(input.progressEnabled)}
  const versionGuard=trustedPredicate(version?'EXISTS(SELECT 1 FROM channel_preferences WHERE operator_id=? AND version=?)':'NOT EXISTS(SELECT 1 FROM channel_preferences WHERE operator_id=?)',version?[old.id,version]:[old.id])
  const current=await row()
  const effect=await prepareChannelReschedule(d.db,ctx,{timezone:current.timezone,start:current.quiet_hours_start,end:current.quiet_hours_end},
   {id:old.id,timezone:input.timezone,mutedKinds:input.mutedKinds,watchOnly:p.permit.policyVersion===0})
  return {
   ...p,guards:[...p.guards,versionGuard,...effect.guards],
   mutations:[...p.mutations,version
    ?{kind:'update',table:preferences,set,where:trustedPredicate('operator_id=? AND version=?',[old.id,version]),expectedRows:1}
    :{kind:'insert',table:preferences,row:{operator_id:old.id,...set}},
   ...effect.mutations],
  }
 }
 return {get,prefs,update,updatePreferences}
}
