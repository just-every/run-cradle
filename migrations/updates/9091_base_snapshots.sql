CREATE TABLE base_snapshots (
 id TEXT PRIMARY KEY NOT NULL,
 app_id TEXT NOT NULL REFERENCES manual_record_bases(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 captured_at INTEGER NOT NULL,
 hour_start INTEGER NOT NULL,
 daily INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 UNIQUE(app_id, hour_start)
);
CREATE INDEX base_snapshot_expiry ON base_snapshots(expires_at);

-- Each record and each member of a collection occupies its own D1 row.
CREATE TABLE base_snapshot_items (
 snapshot_id TEXT NOT NULL REFERENCES base_snapshots(id) ON DELETE CASCADE,
 entity_id TEXT NOT NULL,
 part TEXT NOT NULL,
 item_id TEXT NOT NULL,
 content TEXT NOT NULL,
 PRIMARY KEY(snapshot_id, entity_id, part, item_id)
) WITHOUT ROWID;

-- Historical images can contain a member's identity anywhere in the base.
CREATE TRIGGER retire_base_snapshots_on_erasure AFTER INSERT ON lifecycle_erasures BEGIN
 DELETE FROM base_snapshots WHERE NEW.subject_kind='member' OR app_id=NEW.app_id;
END;
