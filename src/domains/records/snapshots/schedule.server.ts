import { createUlid } from '../../../core/shared/ids'
import { identifier } from '../../admission/sql.server'
import type { DescriptorRegistry, EntityDescriptor } from '../descriptors.server'
import { snapshotObject } from '../manual/snapshot.server'
import { liveSchemaPredicate } from '../trash/schema-markers.server'

export const hour = 3_600_000, day = 24 * hour

async function capture(db: D1Database, base: {id: string; release_id: string}, tables: EntityDescriptor[], now: number) {
  const id = createUlid(), start = Math.floor(now / hour) * hour, midnight = Math.floor(now / day) * day
  // Check the registry against the live schema pointers inside the same transaction as every copy.
  const revisions = tables.map(({schema}) => [schema.id, schema.physicalRevision]).sort(([a], [b]) => a! < b! ? -1 : 1)
  const header = db.prepare(`
    WITH timing AS (SELECT NOT EXISTS(SELECT 1 FROM base_snapshots WHERE app_id=? AND hour_start>=? AND hour_start<?) AS daily)
    INSERT INTO base_snapshots(id,app_id,name,captured_at,hour_start,daily,expires_at)
    SELECT ?,b.id,b.name,?,?,daily,CASE WHEN daily THEN ? ELSE ? END FROM manual_record_bases b,timing
    WHERE b.id=? AND b.release_id=? AND
      (SELECT json_group_array(json_array(id,physical_revision)) FROM
        (SELECT id,physical_revision FROM record_schemas WHERE app_id=b.id AND ${liveSchemaPredicate} ORDER BY id))=?
      AND NOT EXISTS(SELECT 1 FROM lifecycle_erasures WHERE state='pending')
    ON CONFLICT(app_id,hour_start) DO NOTHING
  `).bind(base.id, midnight, midnight+day, id, now, start, midnight+90*day, start+7*day, base.id, base.release_id, JSON.stringify(revisions))
  const exists = 'EXISTS(SELECT 1 FROM base_snapshots WHERE id=?)'
  const insert = 'INSERT INTO base_snapshot_items(snapshot_id,entity_id,part,item_id,content)'
  const statements = [header, db.prepare(`${insert}
    SELECT ?,id,'schema',id,schema_json FROM record_schemas WHERE app_id=? AND ${liveSchemaPredicate} AND ${exists}`).bind(id,base.id,id)]
  for (const descriptor of tables) {
    const parts = [{part:'record', table:descriptor.table}]
    for (const [fieldId, field] of descriptor.fields) if (field.join) parts.push({part:fieldId, table:field.join.table})
    for (const {part, table} of parts) statements.push(db.prepare(`${insert}
      SELECT ?,?,?,id,${snapshotObject(table.writableColumnIds)} FROM ${identifier(table.tableId)} WHERE ${exists}`
    ).bind(id,descriptor.schema.id,part,id))
  }
  for (const [part, table] of [['view','record_views'], ['form','record_forms']] as const) {
    statements.push(db.prepare(`${insert} SELECT ?,entity_id,?,id,json_object('ownerId',owner_id,'definition',json(definition_json))
      FROM ${table} WHERE app_id=? AND deleted_at IS NULL AND ${exists}
      AND entity_id IN (SELECT entity_id FROM base_snapshot_items WHERE snapshot_id=? AND part='schema')`
    ).bind(id,part,base.id,id,id))
  }
  await db.batch(statements)
}

export async function scheduleBaseSnapshots(db: D1Database, registry: DescriptorRegistry, date: Date) {
  const now = date.getTime(), start = Math.floor(now / hour) * hour
  await db.prepare('DELETE FROM base_snapshots WHERE expires_at<=?').bind(now).run()
  const due = await db.prepare(`SELECT b.id,b.release_id FROM manual_record_bases b
    WHERE NOT EXISTS(SELECT 1 FROM base_snapshots WHERE app_id=b.id AND hour_start=?) ORDER BY b.id`
  ).bind(start).all<{id:string; release_id:string}>()
  for (const base of due.results) {
    const tables = registry.list(base.id).filter(d => d.schema.physicalRevision.startsWith('manual_'))
    if (tables.length) await capture(db, base, tables, now)
  }
}
