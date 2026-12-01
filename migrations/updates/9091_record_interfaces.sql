CREATE TABLE record_interface_versions (
 id TEXT PRIMARY KEY,
 app_id TEXT NOT NULL REFERENCES manual_record_bases(id),
 page_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK (version > 0),
 actor_id TEXT REFERENCES authority_principals(id) ON DELETE SET NULL,
 definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
 audience_json TEXT NOT NULL CHECK (json_type(audience_json) = 'array'),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(app_id, page_id, version)
);
CREATE INDEX record_interface_versions_actor ON record_interface_versions(actor_id);

-- Erasure removes identity references from all retained versions.
CREATE TRIGGER record_interface_erase_principal
AFTER UPDATE OF state ON authority_principals
WHEN NEW.state = 'erased' AND OLD.state <> 'erased'
BEGIN
 UPDATE record_interface_versions SET actor_id = NULL WHERE actor_id = NEW.id;
 UPDATE record_interface_versions
 SET audience_json = (SELECT json_group_array(value) FROM json_each(audience_json) WHERE value <> NEW.id)
 WHERE EXISTS (SELECT 1 FROM json_each(audience_json) WHERE value = NEW.id);
END;
