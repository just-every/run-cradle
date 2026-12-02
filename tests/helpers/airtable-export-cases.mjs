import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareAirtableSource, airtableIdentities } from '../../src/domains/records/base-transfer/airtable-source.ts'
import { previewBaseImport } from '../../src/domains/records/base-transfer/plan.ts'
import { moveAirtable } from '../../scripts/import-airtable.mjs'

const baseId = 'app00000000000001'
const tableId = 'tbl00000000000001'
const first = 'fld00000000000001'
const second = 'fld00000000000002'
const recordId = i => 'rec' + String(i).padStart(14, '0')
const record = (i, fields) => ({ id:recordId(i), createdTime:'2026-01-01T00:00:00.000Z', fields })
const rosterPath = '/v0/meta/bases/' + baseId
export function airtableBundle({ fields=[], records=[record(1, {Name:'One'})], views=[], roster={} }={}) {
 const table = {id:tableId, name:'Charges', primaryFieldId:first, views,
  fields:[{id:first, name:'Name', type:'singleLineText'}, ...fields]}
 return {format:'airtable-api-v1', baseId, responses:{
  [rosterPath]:JSON.stringify({id:baseId,name:'Billing',individualCollaborators:{workspaceCollaborators:[],baseCollaborators:[]},groupCollaborators:{workspaceCollaborators:[],baseCollaborators:[]},interfaces:{},inviteLinks:{baseInviteLinks:[],workspaceInviteLinks:[]},...roster}),
  [rosterPath+'/tables']:JSON.stringify({tables:[table]}),
  ['/v0/'+baseId+'/'+tableId]:JSON.stringify({records}),
 }}
}
const prepare = pack => prepareAirtableSource({filename:'billing.airtable.json',
 bytes:Buffer.from(typeof pack==='string'?pack:JSON.stringify(pack))})
async function preview(pack) {
 const source = await prepare(pack)
 return previewBaseImport(source,{name:source.airtable.name},airtableIdentities(source))
}

export async function currency() {
 const pack = airtableBundle({fields:[{id:second,name:'Charge',type:'currency',options:{symbol:'¥',precision:2}}],
  records:[record(1,{Name:'Refund',Charge:-123.125})]})
 const plan = await preview(pack)
 assert.equal(plan.records[0].fields[plan.identities.tables[tableId].fields[second]],'-123.125')
 const loss=plan.source.airtable.losses.find(item=>item.id===second)
 assert.deepEqual(loss?.currencyFormat,{symbol:'¥',precision:2})
}

export async function singleLinkPreference() {
 const pack=airtableBundle({fields:[{id:second,name:'Related',type:'multipleRecordLinks',
  options:{linkedTableId:tableId,prefersSingleRecordLink:true}}],
  records:[record(1,{Name:'Batch',Related:[recordId(2),recordId(3)]}),record(2,{Name:'A'}),record(3,{Name:'B'})]})
 const plan=await preview(pack)
 assert.equal(plan.report.tables[0].created,3)
 const ids=plan.identities.tables[tableId]
 assert.deepEqual(plan.links.find(link=>link.rowKey===recordId(1)).targetRecordIds,[ids.records[recordId(2)],ids.records[recordId(3)]])
 assert.equal(plan.schemaDraft.tables[0].fields.find(field=>field.id===ids.fields[second]).relation.cardinality,'many')
}

export async function fieldIdentity() {
 const pack=airtableBundle({fields:[{id:second,name:first,type:'singleLineText'}],records:[record(1,{Name:'Invoice A',[first]:'Note B'})]})
 const plan=await preview(pack)
 const ids=plan.identities.tables[tableId].fields
 assert.deepEqual([plan.records[0].fields[ids[first]],plan.records[0].fields[ids[second]]],['Invoice A','Note B'])
 const ambiguous=airtableBundle({fields:[{id:second,name:first,type:'singleLineText'}],records:[record(1,{[first]:'Unattributed'})]})
 await assert.rejects(prepare(ambiguous),/ambiguous/i)
}

export async function repeatedResponseKey() {
 const pack=airtableBundle()
 const wire=JSON.stringify(pack).replace('"responses":','"responses":{"unexpected":"unaccounted page"},"responses":')
 await assert.rejects(prepare(wire),/invalid|duplicate/i)
}

export async function repeatedRosterKey() {
 const pack=airtableBundle()
 pack.responses[rosterPath]=pack.responses[rosterPath].replace('"baseCollaborators":[]','"baseCollaborators":[{"userId":"usr00000000000001","email":"a@example.test","permissionLevel":"read"}],"baseCollaborators":[]')
 await assert.rejects(prepare(pack),/invalid|duplicate/i)
}

export async function sourceLossReview() {
 const plan=await preview(airtableBundle({views:[{id:'viw00000000000001',type:'form'}]}))
 assert.deepEqual(plan.source.airtable.losses.filter(item=>item.kind==='form').map(item=>item.id),['viw00000000000001'])
 assert.equal(plan.acknowledgmentRequired,true)
}

export async function grantAccounting() {
 const group={groupId:'ugp00000000000001'}
 const source=await prepare(airtableBundle({roster:{groupCollaborators:{workspaceCollaborators:[group],baseCollaborators:[group]}}}))
 const grants=source.airtable.losses.filter(item=>item.kind==='group')
 assert.deepEqual(grants.map(item=>[item.id,item.scope]).sort(),[[group.groupId,'base'],[group.groupId,'workspace']])
}

export async function driverDiagnostics() {
 const privateDiagnostic='private request details'
 await assert.rejects(moveAirtable(async()=>{throw new Error(privateDiagnostic)},{}),
  error=>!error.message.includes(privateDiagnostic)&&error.message.includes('/auth/csrf'))
}

export async function reviewedFileBinding() {
 const plan=await preview(airtableBundle())
 const routes=[]
 const send=async route=>{
  routes.push(route)
  if(route==='/auth/csrf')return Response.json({})
  if(route.endsWith('/preview'))return Response.json({data:plan})
  throw new Error('Unexpected write')
 }
 await assert.rejects(moveAirtable(send,{}, {apply:true,reviewedFingerprint:'0'.repeat(64)}))
 assert.deepEqual(routes,['/auth/csrf','/api/v1/records/base-import/preview'])
}

export async function unavailableAccessInventory() {
 const pack=airtableBundle()
 const roster=JSON.parse(pack.responses[rosterPath])
 delete roster.interfaces
 delete roster.inviteLinks
 delete roster.groupCollaborators
 roster.sensitivityLabel={id:'slb00000000000001',name:'Confidential',description:'Finance only'}
 pack.responses[rosterPath]=JSON.stringify(roster)
 const {airtable}=await prepare(pack)
 assert.deepEqual(airtable.losses.filter(item=>item.kind==='not-exported').map(item=>item.id).sort(),['groupCollaborators','interfaces','inviteLinks'])
 assert.deepEqual(airtable.losses.filter(item=>item.kind==='sensitivity-label').map(item=>item.id),[roster.sensitivityLabel.id])
}

export async function provenanceGaps() {
 const plan=await preview(airtableBundle())
 const missing=plan.source.airtable.losses.filter(item=>item.kind==='modified-time')
 assert.deepEqual(missing.map(({tableId,recordId})=>[tableId,recordId]),[[tableId,recordId(1)]])
}

export async function reviewableAccess() {
 const person={userId:'usr00000000000001',email:'reader@example.test',permissionLevel:'read'}
 const plan=await preview(airtableBundle({roster:{individualCollaborators:{workspaceCollaborators:[],baseCollaborators:[person]}}}))
 const events=[]
 await moveAirtable(async route=>Response.json(route==='/auth/csrf'?{}:{data:plan}),{}, {people:true,log:event=>events.push(event)})
 assert.deepEqual(events[0].access,[{sourceId:person.userId,role:'read-only'}])
 assert.equal(events[0].fingerprint,plan.fingerprint)
 assert.ok(!JSON.stringify(events).includes(person.email))
}

export async function malformedSessionDiagnostics() {
 const dir=await mkdtemp(join(tmpdir(),'cradle-airtable-cli-'))
 try {
  const file=join(dir,'owner-state.json')
  await writeFile(file,'private-state-marker',{mode:0o600})
  const cli=spawnSync(process.execPath,['scripts/import-airtable.mjs','--origin','http://127.0.0.1','--session',file,'--file','test.airtable.json'],{encoding:'utf8'})
  assert.equal(cli.status,1)
  assert.ok(!cli.stderr.includes('private-state-marker'),'Session file contents reached stderr')
 } finally { await rm(dir,{recursive:true,force:true}) }
}
