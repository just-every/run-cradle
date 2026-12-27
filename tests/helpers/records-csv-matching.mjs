import assert from 'node:assert/strict'
import {createUlid} from '../../src/core/shared/ids.ts'
import {encodeCsv,parseCsv} from '../../src/domains/portability/csv.ts'
import {writeWorkbook} from '../../src/domains/records/workbooks/write.ts'
import {newField} from '../../src/ui/records/schema/templates.ts'
import {cell} from './workbook-fixtures.mjs'

export async function weeklyInventory(h) {
  const fields=[newField('Bin'),newField('Store'),newField('Item'),newField('On hand','number')]
  const [bin,store,item,units]=fields
  const appId=createUlid(),entityId=createUlid(),table={appId,entityId}
  let {r}=await h.create({appId,name:'Stock counts',tables:[{id:entityId,label:'Stock',fields}]})
  const preview=input=>r.csv.preview(h.ctx,{...table,...input})
  const commit=async plan=>(await r.csv.commit(h.ctx,createUlid(),plan.id)).result.value
  const counts=plan=>[plan.creates,plan.updates,plan.unchanged,plan.rejected]
  const read=async()=>{
    const {csv}=await r.csv.exportCsv(h.ctx,{...table,query:{sort:[{fieldId:bin.id,direction:'asc'}]}})
    return parseCsv(new TextEncoder().encode(csv)).rows
  }
  const original=[
    ['A1','Fern','007','3'],['A2','Fern','7','4'],['B1','Cove','007','9'],['B2','Cove','018','14'],
    ['B3','Cove','990','44'],['B4','Cove','990','45'],['Z1','Fern','123','51'],
  ]
  const seed=await preview({csv:encodeCsv(fields.map(f=>f.label),original),mergeFieldId:bin.id,
    mapping:fields.map(f=>({column:f.label,fieldId:f.id}))})
  assert.deepEqual(counts(await commit(seed)),[7,0,0,0])

  const headers=['Shop','Article','Units'],sourceName='Friday counts'
  const mapping=headers.map((column,i)=>({column,fieldId:fields[i+1].id}))
  const match={mapping,mergeFieldIds:[store.id,item.id]}
  await r.csv.mappings(h.ctx,{...table,action:'save',sourceName,...match,expectedVersion:null})
  const dirty=await preview({...match,csv:encodeCsv(headers,[
    ['Fern','007','5'],['Cove','007','9'],['Cove','018','16'],['Fern','018','2'],
    ['','7','6'],['Cove','018','bad'],['Cove','990','47'],['Fern','  ','3'],
  ])})
  assert.deepEqual(counts(dirty),[1,1,1,5])
  assert.deepEqual(dirty.errors.map(e=>e.row),[4,6,7,8,9])
  assert.match(dirty.errors[0].message,/row 7/)
  assert.match(dirty.errors[1].message,/Store/)
  assert.match(dirty.errors[2].message,/row 4.*On hand/)
  assert.match(dirty.errors[3].message,/2 records match/)
  assert.doesNotMatch(dirty.errors[3].label,/B3|B4/,'An ambiguous match must not name an arbitrary bin')
  assert.match(dirty.errors[4].message,/Item/)
  assert.deepEqual(await read(),original)

  // Reopen, reapply the saved mapping by header name, and compare with actual exported cells.
  r=await h.runtime()
  const saved=await r.csv.mappings(h.ctx,{...table,action:'use',sourceName,headers:['Units','Article','Shop']})
  assert.deepEqual(saved.mergeFieldIds,match.mergeFieldIds)
  const corrected={mapping:saved.mapping,mergeFieldIds:saved.mergeFieldIds,
    csv:'Units,Article,Shop\n5,007,Fern\n9,007,Cove\n16,018,Cove\n2,018,Fern\n6,7,Fern'}
  const plan=await preview(corrected)
  assert.deepEqual(counts(plan),[1,3,1,0])
  assert.deepEqual(plan.rows.map(row=>[row.operation,row.before[units.id],row.values[units.id]]),[
    ['update','3','5'],['unchanged',undefined,undefined],['update','14','16'],['create',undefined,'2'],['update','4','6'],
  ])
  assert.match(plan.rows[0].label,/Fern.*007/)
  assert.match(plan.rows[1].label,/Cove.*007/)
  assert.deepEqual(await read(),original)
  assert.deepEqual(counts(await commit(plan)),counts(plan))
  const expected=[['','Fern','018','2'],['A1','Fern','007','5'],['A2','Fern','7','6'],
    ['B1','Cove','007','9'],['B2','Cove','018','16'],...original.slice(4)]
  assert.deepEqual(await read(),expected)
  r=await h.runtime()
  assert.deepEqual(counts(await commit(await preview(corrected))),[0,0,5,0])
  assert.deepEqual(await read(),expected)
  assert.deepEqual(counts(await preview({...corrected,mergeFieldIds:[]})),[5,0,0,0],'Creating every row requires an explicit choice')
  await assert.rejects(preview({...corrected,mapping:mapping.slice(1)}),/mapped/,'Dropping a matching column cannot turn a pair into a single match')

  // When a pair really has two bins, a third field can identify one of them.
  const specific=await preview({csv:'Shop,Article,Units,Bin\nCove,990,47,B4',
    mapping:[...mapping,{column:'Bin',fieldId:bin.id}],mergeFieldIds:[store.id,item.id,bin.id]})
  assert.deepEqual(counts(await commit(specific)),[0,1,0,0])
  assert.deepEqual((await read()).slice(-3),[original[4],['B4','Cove','990','47'],original[6]])

  // A repeated item can arrive with its accent written two different ways.
  const stored='Cre\u0300me tile',incoming='Cr\u00e8me tile'
  const start=await preview({...match,csv:encodeCsv(headers,[['Fern',stored,'8']])})
  await commit(start)
  const before=await read(),readings=[['Fern',incoming,'7'],['Fern',stored,'12']]
  const reordered=[...headers].reverse()
  const bytes=writeWorkbook([
    {name:'Readings',headers,rows:readings.map(([shop,article,count])=>[cell(shop),cell(article),cell(count,'number')])},
    {name:'Recount',headers:reordered,rows:[[cell('10','number'),cell(incoming),cell('Fern')]]},
  ])
  const file={filename:'count.xlsx',base64:Buffer.from(bytes).toString('base64')}
  for(const source of [{csv:encodeCsv(headers,readings)},{workbook:{...file,sheet:'Readings'}}]){
    const disputed=await preview({...match,...source})
    assert.deepEqual(counts(disputed),[0,0,0,2])
    assert.deepEqual(disputed.errors.map(error=>error.row),[2,3])
    assert.deepEqual(disputed.matchReview.headers,headers)
    const [review]=disputed.matchReview.groups
    assert.deepEqual(review.file.map(entry=>entry.values),readings)
    assert.deepEqual(review.table.map(values=>[values[item.id],values[units.id]]),[[stored,'8']])
  }
  assert.deepEqual(await read(),before)

  // The second sheet has one verified reading and the same columns in a different order.
  r=await h.runtime()
  const used=await r.csv.mappings(h.ctx,{...table,action:'use',sourceName,headers:reordered})
  const retry={mapping:used.mapping,mergeFieldIds:used.mergeFieldIds,workbook:{...file,sheet:'Recount'}}
  const recount=await preview(retry)
  assert.deepEqual(counts(recount),[0,1,0,0])
  assert.equal(recount.rows[0].id,start.rows[0].id)
  assert.deepEqual(recount.rows[0].values,{[units.id]:'10'})
  await commit(recount)
  const after=before.map(row=>row[2]===stored?[...row.slice(0,3),'10']:row)
  assert.deepEqual(await read(),after)
  assert.deepEqual(counts(await commit(await preview(retry))),[0,0,1,0])
  assert.deepEqual(await read(),after)
}
