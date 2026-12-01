CREATE INDEX evidence_sources_subject ON evidence_sources(app_id, entity_id, record_id);
CREATE INDEX evidence_staging_files_subject ON evidence_staging_files(record_id, value);
