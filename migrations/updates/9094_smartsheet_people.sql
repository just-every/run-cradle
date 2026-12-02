-- The people step is applied at most once, atomically with its count-only receipt.
CREATE TABLE smartsheet_people_receipts (
 job_id TEXT PRIMARY KEY,
 receipt_json TEXT NOT NULL CHECK (json_valid(receipt_json))
);
