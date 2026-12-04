# Cradle agent tools

<!-- Generated from agent-surface.json by node scripts/write-agent-docs.mjs. -->

Use the Business MCP endpoint at `/mcp`. It returns HTTP 401 with a
`resource_metadata` challenge before sign-in. With a scoped Business bearer
credential, use `tools/list` to discover the tools and their input schemas.
Follow the [Business pairing and policy guide](agent-door.md).

| Tool | Scope | Access | Contract clauses |
| --- | --- | --- | --- |
| `cradle.activity.read` | `cradle:read` | Read | ACT-001, ACT-003, COLLAB-001, COLLAB-002 |
| `cradle.audit.query` | `cradle:read` | Read | PERM-008, PERM-010, PERM-011, PERM-012, PERM-013, ACT-001 |
| `cradle.bases.list` | `cradle:read` | Read | RECORDS-001 |
| `cradle.campaigns.query` | `cradle:read` | Read | CAMP-001, CAMP-004, CAMP-005, CAMP-006, CAMP-007, CAMP-012, VIEW-001, VIEW-002, VIEW-003, VIEW-004, VIEW-005, VIEW-007 |
| `cradle.campaigns.read` | `cradle:read` | Read | CAMP-001, CAMP-004, CAMP-005, CAMP-006, CAMP-007, CAMP-012 |
| `cradle.decisions.read` | `cradle:read` | Read | DEC-001, DEC-004, DEC-005, DEC-006, DEC-007 |
| `cradle.files.read` | `cradle:read` | Read | FILE-001, FILE-002 |
| `cradle.forms.read` | `cradle:read` | Read | FORM-001, FORM-002 |
| `cradle.notifications.read` | `cradle:read` | Read | NOTIFY-001, NOTIFY-003, NOTIFY-004, NOTIFY-005, NOTIFY-006, NOTIFY-008, NOTIFY-009 |
| `cradle.operations.observe` | `cradle:read` | Read | AGENT-004, AGENT-005 |
| `cradle.records.history` | `cradle:read` | Read | COLLAB-002 |
| `cradle.records.query` | `cradle:read` | Read | RECORDS-001, FIELD-005, CALC-002, VIEW-003, VIEW-005, VIEW-007, VIEW-016, VIEW-017 |
| `cradle.records.read` | `cradle:read` | Read | RECORDS-001, PERM-002, PERM-003 |
| `cradle.schema.inspect` | `cradle:read` | Read | RECORDS-002, FIELD-003, PERM-003 |
| `cradle.usage.read` | `cradle:read` | Read | AI-004, AI-005, AI-006 |
| `cradle.views.list` | `cradle:read` | Read | RECORDS-003 |
| `cradle.views.read` | `cradle:read` | Read | RECORDS-003 |
| `cradle.views.revisions` | `cradle:read` | Read | RECORDS-003 |
| `cradle.views.save` | `cradle:write` | Write | RECORDS-003, VIEW-008, VIEW-009, VIEW-010, VIEW-011, VIEW-012, VIEW-013, VIEW-017 |
