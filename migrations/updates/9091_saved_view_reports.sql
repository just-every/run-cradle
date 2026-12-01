CREATE TABLE saved_view_reports (
  id TEXT PRIMARY KEY,
  view_id TEXT NOT NULL REFERENCES record_views(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('daily','weekly','monthly')),
  state TEXT NOT NULL CHECK (state IN ('active','paused','stopped')),
  last_slot INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX saved_view_reports_recipient ON saved_view_reports(view_id,recipient_id)
  WHERE state IN ('active','paused');
CREATE INDEX saved_view_reports_view ON saved_view_reports(view_id,state,updated_at,id);
CREATE INDEX saved_view_reports_due ON saved_view_reports(cadence,last_slot,id) WHERE state='active';

CREATE TABLE saved_view_report_deliveries (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES saved_view_reports(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL,
  slot_label TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('dispatching','accepted','failed','unknown')),
  receipt_id TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(report_id,slot)
);
CREATE INDEX saved_view_report_interruptions ON saved_view_report_deliveries(updated_at,id) WHERE state='dispatching';
