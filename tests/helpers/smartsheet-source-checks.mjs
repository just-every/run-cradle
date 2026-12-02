import './typescript-loader.mjs'
import assert from 'node:assert/strict'
import {prepareSmartsheetSource} from '../../src/domains/records/base-transfer/smartsheet/source.ts'
import {previewBaseImport} from '../../src/domains/records/base-transfer/plan.ts'
import {allocateImportIdentities} from '../../src/domains/records/base-transfer/source.ts'
import {buildReceipt} from '../../src/domains/records/base-transfer/receipt.ts'
import {tabularSource} from '../../src/domains/records/workbooks/source.ts'

function capture(column, cells) {
  return {
    sheets:[{id:1,name:'Invoices',totalRowCount:cells.length,
      columns:[{id:2,title:'Customer',type:'TEXT_NUMBER',primary:true},{id:3,...column}],
      rows:cells.map((cell,i)=>({id:String(20+i),rowNumber:i+1,createdAt:'2026-01-01T00:00:00Z',
        modifiedAt:'2026-01-01T00:00:00Z',cells:[{columnId:2,value:'Customer'},{columnId:3,...cell}]}))}],
    users:{pageNumber:1,totalCount:0,totalPages:1,data:[]},shares:{1:{item:{items:[]},workspace:{items:[]}}},
  }
}
const read=c=>prepareSmartsheetSource({filename:'invoices.smartsheet.json',bytes:Buffer.from(JSON.stringify(c))})
const plan=source=>previewBaseImport(source,{name:'Invoices'},allocateImportIdentities(source))
const values=preview=>preview.records.map(r=>Object.fromEntries(preview.schemaDraft.tables[0].fields.map(f=>[f.label,r.fields[f.id]])))

function sourceMetadata() {
  const c=capture({title:'Value',type:'TEXT_NUMBER'},[{value:'Quarterly',linksOutToCells:[{sheetId:7,rowId:8,columnId:9}]}])
  c.sheets[0].summary={fields:[{id:99,title:'Budget',type:'TEXT_NUMBER',displayValue:'€45'}]}
  c.sheets[0].crossSheetReferences=[{name:'Costs range',sourceSheetId:7}]
  const o=read(c).smartsheet.omissions
  assert.ok(o.some(item=>item.kind==='summaryFields'&&item.id==='99'))
  assert.ok(o.some(item=>item.kind==='crossSheetReferences'&&item.id==='Costs range'))
  assert.ok(o.some(item=>item.kind==='outboundCellLinks'&&item.rowId==='20'))
}

function readOnlySheet() {
  const c=capture({title:'Value',type:'TEXT_NUMBER'},[])
  c.sheets[0].readOnly=true
  assert.ok(read(c).smartsheet.omissions.some(o=>o.kind==='readOnlySheets'&&o.sheetId==='1'))
}

function monetaryDisplay() {
  const p=plan(read(capture({title:'Amount',type:'TEXT_NUMBER'},[
    {value:1023.456789,displayValue:'€1,023.46'},{value:0.125,displayValue:'12.5%'},
  ])))
  const rows=values(p)
  assert.deepEqual(rows.map(r=>r.Amount),['1023.456789','0.125'])
  assert.ok(Object.values(rows[0]).includes('€1,023.46'))
  assert.ok(Object.values(rows[1]).includes('12.5%'))
}

function cellObjectValues() {
  for(const [type,input,expected] of [
    ['TEXT_NUMBER',{objectValue:18.25},'18.25'],['TEXT_NUMBER',{objectValue:'00123'},'00123'],
    ['CHECKBOX',{objectValue:true},true],['DATE',{objectValue:{objectType:'DATE',value:'2026-05-18'}},'2026-05-18'],
  ]){
    const p=plan(read(capture({title:'Value',type},[input])))
    assert.equal(values(p)[0].Value,expected)
    if(typeof input.objectValue==='number')assert.equal(p.schemaDraft.tables[0].fields[1].type,'number')
  }
}

function unmappedCell() {
  const c=capture({title:'Duration',type:'DURATION'},[{objectValue:{objectType:'DURATION',days:29}}])
  const p=plan(read(c))
  assert.ok(Object.values(values(p)[0]).includes('29')||p.report.smartsheet.omissions.some(o=>o.id==='1:20:3'&&o.reason))
}

function overlappingShares() {
  const c=capture({title:'Value',type:'TEXT_NUMBER'},[]),share={id:'shareA',type:'USER',accessLevel:'VIEWER',scope:'ITEM',userId:9}
  c.shares[1].item.items=[share]
  c.shares[1].workspace.items=[{...share},{...share,id:'shareB',scope:'WORKSPACE'}]
  assert.deepEqual(read(c).smartsheet.shares.map(s=>s.id),['shareA','shareB'])
  c.shares[1].workspace.items[0].accessLevel='EDITOR'
  assert.throws(()=>read(c))
}

function inaccessibleLink() {
  const p=plan(read(capture({title:'Value',type:'TEXT_NUMBER'},[{value:'cached',linkInFromCell:{status:'INACCESSIBLE'}}])))
  assert.equal(values(p)[0].Value,'cached')
  assert.ok(p.report.smartsheet.omissions.some(o=>o.kind==='cellLinks'&&o.id==='1:20:3'))
}

function rejectedRowId() {
  const c=capture({title:'Due',type:'DATE'},[{value:'TBD'}])
  c.sheets[0].rows[0].id='98765432109876543'
  const p=plan(read(c))
  const status={job:{id:'job',state:'completed'},report:p.report,reconciliation:{ok:true,missing:[],extra:[],duplicate:[],mismatched:[]}}
  const receipt=buildReceipt({...p,status,files:[],pendingByEntity:new Map()})
  assert.equal(receipt.tables[0].rejections[0].row,'98765432109876543')
}

function overlappingThreads() {
  const c=capture({title:'Value',type:'TEXT_NUMBER'},[{}])
  c.sheets[0].discussions=[{id:50,commentCount:2}]
  c.sheets[0].rows[0].discussions=[{id:50,commentCount:2,comments:[{id:51,attachments:[{id:55}]}]}]
  const losses=read(c).smartsheet.omissions
  assert.deepEqual(losses.filter(o=>o.kind==='comments').map(o=>[o.id,o.count??1]).sort(),[['50',1],['51',1]])
  assert.deepEqual(losses.filter(o=>o.kind==='attachments').map(o=>o.id),['55'])
}

function workbookBlank() {
  const source=tabularSource([{name:'Jobs',headers:['Name','Note'],rows:[
    [{value:'Work',type:'text'},{value:null,type:'text'}]]}],{filename:'jobs.xlsx',bytes:Buffer.from('')},'xlsx')
  assert.equal(values(plan(source))[0].Note,'')
}

export function checkSmartsheetSources(){
  monetaryDisplay()
  cellObjectValues()
  unmappedCell()
  overlappingShares()
  readOnlySheet()
  inaccessibleLink()
  rejectedRowId()
  overlappingThreads()
  sourceMetadata()
  workbookBlank()
}
