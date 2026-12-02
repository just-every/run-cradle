import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { adoptUpload, finish } from './import-effects.mjs'

export async function airtableViewCsvReplay(h) {
 const name = 'People-Grid view.csv'
 const bytes = await readFile(new URL('../fixtures/base-transfer/project-tracker/csv/'+name, import.meta.url))
 const files = [{name, bytes}], options = {name:'Airtable CSV cutover'}
 async function apply() {
  const {job} = await adoptUpload(h, files, options)
  await finish(h, job.id, 'resume', 'completed')
  return (await h.request('/api/v1/records/base-import/jobs/'+job.id+'/receipt.json')).data
 }
 const first = await apply()
 const repeat = await apply()
 for(const receipt of [first,repeat])assert.deepEqual([receipt.tables[0].rowsRead,receipt.progress.appliedRecords],[3,3])
 assert.deepEqual([repeat.job.id, repeat.job.appId], [first.job.id, first.job.appId],
  'Replaying the same Airtable view CSV must return the original job and base')
}
