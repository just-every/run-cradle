CREATE TABLE record_approval_queues (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX record_approval_queues_table ON record_approval_queues(app_id, entity_id, id);
