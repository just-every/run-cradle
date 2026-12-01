CREATE TABLE record_watches (
 id TEXT PRIMARY KEY,
 operator_id TEXT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
 app_id TEXT NOT NULL,
 entity_id TEXT NOT NULL,
 target_kind TEXT NOT NULL CHECK(target_kind IN ('record','view','table')),
 target_id TEXT NOT NULL,
 frequency TEXT NOT NULL CHECK(frequency IN ('immediate','daily')),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(operator_id, app_id, entity_id, target_kind, target_id)
);
CREATE INDEX record_watches_scope ON record_watches(app_id, entity_id);

-- Each committed fact has at most one candidate per recipient, even if
-- several watches cover it. Keep pointers to the facts, never a copy of cells.
CREATE TABLE record_watch_events (
 event_id TEXT NOT NULL REFERENCES admission_audit(id) ON DELETE CASCADE,
 operator_id TEXT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
 command_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 watch_ids TEXT NOT NULL,
 digest_date TEXT,
 notification_id TEXT REFERENCES notifications(id) ON DELETE CASCADE,
 PRIMARY KEY(event_id, operator_id)
);
CREATE INDEX record_watch_pending ON record_watch_events(created_at, event_id, operator_id)
 WHERE digest_date IS NULL AND notification_id IS NULL;
CREATE INDEX record_watch_wake ON record_watch_events(command_id)
 WHERE digest_date IS NULL AND notification_id IS NULL;
CREATE INDEX record_watch_digest ON record_watch_events(digest_date, operator_id)
 WHERE notification_id IS NULL;
CREATE INDEX record_watch_notice ON record_watch_events(notification_id);

CREATE TRIGGER capture_record_watch_event AFTER INSERT ON admission_audit
WHEN NEW.action IN ('record.create','record.patch','record.undo','record.restore')
 AND json_extract(NEW.subject_json,'$.recordId') IS NOT NULL
 AND EXISTS(SELECT 1 FROM command_admissions c WHERE c.command_id=NEW.command_id AND c.state='admitted'
  AND c.action NOT LIKE 'base-import.%')
BEGIN
 INSERT INTO record_watch_events(event_id,operator_id,command_id,created_at,watch_ids)
 SELECT NEW.id,w.operator_id,NEW.command_id,NEW.created_at,json_group_array(w.id)
 FROM record_watches w JOIN operators o ON o.id=w.operator_id AND o.active=1
 WHERE w.app_id=NEW.app_id AND w.entity_id=json_extract(NEW.subject_json,'$.entityId')
  AND (w.target_kind<>'record' OR w.target_id=json_extract(NEW.subject_json,'$.recordId'))
  AND w.operator_id<>COALESCE(
   (SELECT p.human_id FROM authority_principals p WHERE p.id=NEW.actor_id),
   (SELECT p.human_id FROM authority_delegations d JOIN authority_principals p ON p.id=d.issuer_id
    WHERE d.principal_id=NEW.actor_id AND d.kind='api-key'), NEW.actor_id)
 GROUP BY w.operator_id;
END;
