# Move a Smartsheet workspace into Cradle

Use a current Cradle installation-owner session. The import reads an offline capture and never connects to Smartsheet. Keep the capture private. It contains names, permissions and business records.

## Capture the source

Use a read-only capture from an authorized workspace owner and system administrator. Choose the full sheet set, including archive sheets. Cradle can preview the Excel file from a Smartsheet backup through its workbook importer. For a move that also carries people and permissions, use the API responses below. They supply stable row IDs, contact details, ancestry, the roster and shares. [Smartsheet data backups](https://help.smartsheet.com/articles/506499-back-up-your-data)

Put the unmodified response objects into one file named `*.smartsheet.json` as follows.

| Top-level key | Response to place there |
| --- | --- |
| `sheets` | Array with one complete `GET /2.0/sheets/{sheetId}?page=1&pageSize=10000&level=2&include=objectValue,writerInfo,attachments,discussions,crossSheetReferences` response per sheet. |
| `users` | Complete `GET /2.0/users?includeAll=true` response, with all account statuses. For a seat-based plan, add the source `planId` so the response includes seat and external-user information. |
| `shares` | Object keyed by decimal sheet ID. For each sheet, put the complete `GET /2.0/shares?assetType=sheet&assetId={sheetId}&sharingInclude=ITEM` response under `item` and the response for `sharingInclude=WORKSPACE` under `workspace`. |

An inclusive workspace sharing response may repeat an item share. Cradle counts matching copies once per sheet and rejects conflicting copies. Get Sheet can include discussion metadata without the comment bodies. When only the thread count is supplied, the receipt includes a `count` for the unavailable comments and identifies their thread. To retain exact comment IDs and text in the source evidence, use List Discussions with `include=comments,attachments` and use its matching complete discussion objects in the sheet capture. [List discussions](https://developers.smartsheet.com/api/smartsheet/openapi/discussions/discussions-list)

Use the API response files as JSON bytes when assembling the envelope. JavaScript parsing followed by re-serialization can round Smartsheet integer IDs before they reach Cradle. A user capture with incomplete totals, a sheet with missing rows, or a share response with a continuation key is refused. Capture this selection with at most 20 sheets and a complete set of up to 10,000 rows per sheet. Cradle's ordinary import field, plan and operator limits also apply. Deleted rows no longer returned by Get Sheet are outside the input counts. Include a separate archive sheet where the company keeps closed work. [Get Sheet](https://developers.smartsheet.com/api/smartsheet/openapi/sheets/getsheet) · [List users](https://developers.smartsheet.com/api/smartsheet/openapi/users/list-users) · [List asset shares](https://developers.smartsheet.com/api/smartsheet/openapi/sharing/list-asset-shares)

## Run the move

1. Sign in as the installation owner and open `/app` to establish a current Cradle session. Use its same-origin requests and the current CSRF header from `/auth/csrf`. Keep the session in the agent's authenticated browser or HTTP client.
2. Call `POST /api/v1/records/base-import/preview` with multipart fields `files` (one capture) and `options` (JSON object with `name`). Preview writes nothing. Read `report.tables`, `report.smartsheet` and `source.smartsheet`, which show the source roster, shares and itemized losses. Stop before applying if anything essential has no destination.
3. For a destination that already holds data, take a [whole-installation restore point](../docs/installation-archives.md) before review and adoption.
4. Call `/review` with the same multipart fields plus `identities` and `fingerprint` from preview and `acceptLoss=true`. Then call `/adopt` with the returned `reviewId`, `fingerprint` and `physicalFingerprint`, and `acceptLoss: true`. POST an empty JSON object to `/jobs/{id}/resume` until the job completes. A job in an error or reversal state requires its report to be read before further action.
5. After reconciliation, call `POST /jobs/{id}/smartsheet-people` with `{"acceptActivePeople":true}` to carry eligible active accounts and shares. Use `GET /jobs/{id}/receipt.json`, `/report.json` and `/source-record-map.json` under the same import path to reconcile counts and find imported IDs.
6. Read back data as the owner, then as a customer with a source Viewer share. Check the imported base remains private when signed out.

The repository's [agent helper](../scripts/move-smartsheet.mjs) exports `planSmartsheetMove(request, filename, name)` and `applySmartsheetMove(request, plan, acknowledgment)`. Pass a `request(path, init)` function bound to the owner session. Provide `acceptLoss`, `acceptActivePeople`, a request deadline through `signal`, and optionally `onStage` for timing. The helper returns the job and receipt. Keep only counts and IDs in shared evidence.

A repeated upload of the same bytes by the same owner resumes the retained review or job. Before adoption, uploading again can renew an expired review or replace a mapping. Only the current approval applies. It neither duplicates records nor reapplies the people step. A changed capture is a new import into a new base. The native records Undo reverses records and links. The separate people step creates installation identities and base roles. Use the restore point to reverse the entire move.

## Field and access mapping

| Smartsheet input | Cradle behavior |
| --- | --- |
| Sheet, row ID, row order | One table per sheet. The ID map qualifies row IDs by sheet. The **Smartsheet row number** field can sort records in source order. Duplicate primary labels are independent rows. |
| Text/number, checkbox, date, picklists | Plain text and numeric-only columns are mapped separately. Mixed number/text columns retain exact numeric lexemes as text. When Smartsheet supplies a different display string for a number, a companion display field keeps its currency, rounding or percent presentation alongside the exact number. Checkbox, date, ordered multi-select and unused picklist choices are preserved. |
| Row creation/modification | Native record timestamps retain the source instant. Writer names and addresses remain readable fields. Contact columns keep names and addresses as text. A wall-clock date/time without an offset is stored as text. |
| Parent, predecessor and inbound cell link | Native record links use source IDs. The original cell value stays in its column. Broken links, live cell sync and dependency scheduling are itemized separately. |
| Active plan users | Existing active accounts match by normalized email. New active internal members enter as members, with no password, invitation, confirmation or message generated by import. Existing inactive identities and non-active source users remain untouched and are listed in the receipt. New source guests and users flagged external receive a guest account restricted to the destination base when they have a uniform Viewer share. Provisional seats are reported with their access withheld because Cradle cannot enforce their expiry. The receipt explains any external identity or access Cradle cannot represent. Existing Cradle profiles and credentials retain their values. |
| Viewer, Commenter, Editor | Uniform shares across all captured sheets map to read-only, commenter and editor. The matching Cradle owner retains owner access. Partial or conflicting access, groups, unsupported roles, editor grants on selections with source locks, write or comment grants on read-only sheets, and unmatched shares are reported without expanding access. The people step rechecks installation ownership, the selected tables and their records in the grant transaction. The receipt shows people as pending until that transaction commits. Source tenant-admin flags confer no installation privileges. |
| Attachments, discussions, comments, hyperlinks, locks, formulas, sheet summaries and cross-sheet formula ranges | The source bytes are retained. The receipt names the affected source IDs and reasons. The formula output and hyperlink label still enter their ordinary fields. Attachment bytes, comment threads, live formulas, row locks and hyperlinks are not recreated. |
| Other source features | Forms, dashboards, saved views, workflows, account credentials, activity/deleted-row history and source subscriptions are not in this capture. Capture those separately for review if the company relies on them. |

The Meridian Field Services fixture has synthetic API response objects only. It contains active and non-active accounts, duplicate labels, a closed-work archive, repeated DST wall times, Unicode and long text, two working cell links and a broken link to a deleted row. [Fixture](../tests/fixtures/smartsheet/meridian.smartsheet.json)
