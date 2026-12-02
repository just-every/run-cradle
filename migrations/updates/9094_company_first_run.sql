CREATE TABLE cradle_company_start (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  profile_json TEXT NOT NULL,
  staged_at TEXT NOT NULL
);
