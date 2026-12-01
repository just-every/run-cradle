import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './helpers/records-manual-harness.mjs'
import { scheduleBaseSnapshots } from '../src/domains/records/snapshots/schedule.server.ts'

const hour = 3_600_000, day = 24 * hour

test('[SNAP-001] hourly captures survive seven days and the first capture of each UTC day survives ninety', async () => {
  const h = await harness()
  try {
    const {r, draft} = await h.create()
    const start = Date.UTC(2026,0,1), end = start + 90*day + hour
    const tick = at => scheduleBaseSnapshots(h.db,r.registry,new Date(at))
    for (let at = start; at <= end; at += at < end-8*day ? day : hour) await tick(at)
    await Promise.all([tick(end+60000),tick(end+60000)])
    const points = h.sql.prepare('SELECT * FROM base_snapshots WHERE app_id=? ORDER BY hour_start').all(draft.appId)
    assert.deepEqual(points.filter(p => p.daily).map(p => p.hour_start), Array.from({length:90}, (_,i) => start+(i+1)*day))
    assert.deepEqual(points.filter(p => p.hour_start > end-7*day).map(p => p.hour_start), Array.from({length:168}, (_,i) => end-(167-i)*hour))
    assert.equal(points.filter(p => !p.daily && p.hour_start <= end-7*day).length, 0)
    assert.equal(points.at(-1).captured_at,end)
    assert.ok(points.every(p => p.expires_at>end))
    assert.equal(h.sql.prepare('SELECT count(*) AS n FROM base_snapshot_items WHERE snapshot_id NOT IN (SELECT id FROM base_snapshots)').get().n,0)
  } finally { h.close() }
})
