# Move in from Airtable

In Cradle, open **Records → Import a base** (also available at `/app/import`), then choose **Airtable API export**.
Use this option to preserve record IDs, linked records, field types, and individual
base access. Plain Airtable CSV is also supported through the CSV option. It only
contains the rows and columns exposed by each downloaded view. It omits the
collaborator roster. Uploading the same view CSV again creates another base.
To resume a CSV import, use its original job ID.

## Assemble the export

Use the company's read-only Airtable access to capture these responses for one base.
Cradle reads the resulting file offline. The file contains response bodies only.
Keep authentication headers, credentials and request logs outside it.

1. Save the body of [Get base schema](https://airtable.com/developers/web/api/get-base-schema).
2. For every table in the schema, [list records](https://airtable.com/developers/web/api/list-records)
   using the table ID and the JSON cell format. Leave `maxRecords`, `fields`, and
   filters unset. Follow each `offset` until the last response has none. Keep page
   order. Field IDs can be requested with `returnFieldsByFieldId=true`. A named
   view may set the order if it contains all records in the table.
3. Save the body of [Get base collaborators](https://airtable.com/developers/web/api/get-base-collaborators)
   with `include[]=collaborators`, and include `inviteLinks` and `interfaces` to
   account for those separately. Deleted records and deleted collaborators are
   outside these Airtable responses.

Make one `*.airtable.json` file with `format: "airtable-api-v1"`, `baseId`, and a
`responses` object. Each value in `responses` is the UTF-8 response body as a JSON
**string**. This preserves its bytes and exact numeric values. Keys use the paths
below. Include only the `offset` query parameter in page keys, encoded with
`URLSearchParams`. For example, the JSON shape can be produced with these local files:

```sh
jq -n --arg base "$base_id" --arg table "$table_id" --arg offset "$encoded_offset" \
  --rawfile schema schema.json --rawfile people collaborators.json \
  --rawfile first table-page-1.json --rawfile last table-page-2.json \
  '{format:"airtable-api-v1",baseId:$base,responses:{
    ("/v0/meta/bases/"+$base+"/tables"):$schema,
    ("/v0/meta/bases/"+$base):$people,
    ("/v0/"+$base+"/"+$table):$first,
    ("/v0/"+$base+"/"+$table+"?offset="+$offset):$last
  }}' > company.airtable.json
```

Include the first page even for an empty table. The synthetic
[Juniper export](../tests/fixtures/base-transfer/juniper-airtable/juniper.airtable.json)
shows three tables, field-name and field-ID responses, and pagination.

## Review and apply

Preview the original file, compare the planned counts with the export, and
review each rejection, link difference, and source item without a destination.
The same owner-only HTTP endpoints serve browser and agent callers.

| Operation | File or request |
| --- | --- |
| `POST /api/v1/records/base-import/preview` | Multipart `files` with one bundle and `options` JSON. Use `{"name":"","airtablePeople":true}` to use the source base name and review access migration. |
| `POST /api/v1/records/base-import/review` | Same multipart file and options plus the preview's `fingerprint` and `acceptLoss=true` after review. |
| `POST /api/v1/records/base-import/adopt` | JSON with `reviewId`, `fingerprint`, `physicalFingerprint`, and `acceptLoss`. |
| `POST /api/v1/records/base-import/jobs/{id}/resume` | JSON `{}`. Repeat until the job is complete. A retry can finish access if the job completed before that step. |
| `GET /api/v1/records/base-import/jobs/{id}/receipt.json` | Retained counts, reconciled effects, person outcomes and losses. The same job has `source-record-map.json` and `source-record-map.csv`. |

Use a current installation-owner browser session, an `Origin` matching the
installation, and its `x-csrf-token` from `GET /auth/csrf` for writes. Open the
signed-in workspace before the first preview. The repository includes a driver
that uses an existing, private Playwright owner storage state. It prints counts
and source IDs. Run it first without `--apply`, then repeat with `--apply --fingerprint <reviewed-fingerprint>` once
the report has been reviewed and an installation restore point is available. The fingerprint binds the file and options, including access approval.

```sh
node scripts/import-airtable.mjs --origin "$cradle_origin" \
  --file company.airtable.json --session .private/owner-storage.json --people
```

Before adoption you can revise the mapping or access choice and review it again.
With the adopted file and review options, a second apply returns the same job.
Changed snapshots are refused for that source base. This is a one-time cutover
with repeat-safe recovery, and source edits after capture need a separately
reviewed migration. Keep the retained job ID for resuming or undoing it.

## What carries over

- Records keep distinct IDs even with identical display names. Cradle resolves
  links by Airtable record ID, reports missing targets, and preserves timestamps
  as UTC instants. A whole-record datetime last-modified field supplies native
  updated times when present. An `Archived` select value stays a field value.
- Currency amounts keep their exact decimal values. The receipt records the
  exported symbol and display precision. A symbol alone does not establish an
  ISO currency. No amount is rounded to the display precision.
- With explicit access approval, active individual collaborators receive the
  mapped Cradle role on the imported base only. Check source editing restrictions
  before approving access. The roster supplies base roles and omits table and
  field editing restrictions. Leave access migration off when those restrictions
  need to be recreated first. Workspace and base grants
  for one user use the highest source permission. Cradle matches existing
  active accounts by email and creates new active accounts without invitations.
  Existing inactive accounts are left in place and reported. Usernames come
  from collaborator cells when available or use the exported email. Existing
  names and roles on other bases are preserved. Imported people authenticate
  through the installation's normal sign-in when they choose to open it. Neither
  the record nor access import sends messages to them.
- Cradle reports group grants, outstanding invitations and interface-only
  access without widening them. Collaborator cells preserve exported text, and
  the receipt identifies the fields whose assignments or authors are inert.
- The receipt names unsupported views, forms, interfaces and attachment
  references. Attachment URLs may expire and do not contain the file bytes.
  The covered export responses do not include record comments or deleted records.
  Formula and rollup results can be kept as values. Their behavior needs a rebuild.
- Undo reverses imported record and link effects under the usual conflict
  rules. The base schema, retained upload and approved access remain. The owner
  can manage those roles in **People**. A newly admitted restore owner can finish
  the records job. Pending access approvals stay with the original owner, and
  the receipt lists those people for fresh review.
