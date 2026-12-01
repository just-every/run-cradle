CREATE TABLE manual_custom_roles (
  id TEXT PRIMARY KEY NOT NULL,
  app_id TEXT NOT NULL REFERENCES manual_record_bases(id),
  name TEXT NOT NULL COLLATE NOCASE,
  grants_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(app_id, name)
);

ALTER TABLE manual_base_roles ADD COLUMN custom_role_id TEXT REFERENCES manual_custom_roles(id);
CREATE INDEX manual_base_roles_custom ON manual_base_roles(app_id, custom_role_id);
