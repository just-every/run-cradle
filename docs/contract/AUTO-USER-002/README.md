# AUTO-USER-002 — additional admitted triggers

Status: partial. Supported triggers include record creation, record updates,
selected-field updates, workspace-zoned schedules, date-field offsets and saved
form submissions.
Definitions remain strict and versioned. The installation owner's current
approval, credential, membership, row policy and field policy govern every run.
No new public ingress, sender or consent is introduced.

Selected-field updates inspect the existing committed admission audit facts.
An unrelated field or an unchanged named value does not start a run. A selected
field must be readable when approved. A write-only/unavailable before or after
cell does not provide evidence of a named value change and is not used to start
an outbound action.

Schedules support every N minutes, with N at least 15 and a multiple of 15;
hourly, daily, weekly and monthly rules. They use the workspace time zone and an
explicit first-eligible instant. A schedule names a currently readable record
for its actions. The existing every-minute cron admits a durable event and uses
the ordinary automation runtime. Local wall-clock slot identities and the saved
cursor coalesce an outage into one latest eligible run. Restart and repeated
cron delivery do not create another run for the same slot. Repeated DST local
minutes have one identity; a monthly day absent from a month is skipped.

Date offsets find readable records whose date reaches the selected offset in
the workspace calendar, once per record/field/offset date. Current field type
and readability are rechecked. A record hidden by the author's current row rule
never starts a run. The proof uses a read-scoped notification action; the
existing grant door continues to refuse a write approval exceeding its issuer's
row/action scope. No authority policy or lifetime is widened.

The automation screen shows a read-only summary for selected-field updates,
schedules and date offsets authored through the API. For form submissions, an
author can choose a saved record creation form for the selected application and
table, add existing actions and reopen the editor to change the form. D1
captures the matching enabled definition versions in the same transaction that
creates the record. The run uses the existing owner approval and record policy.
A rejected submission, another form on the same table or a grid
create yields zero runs for that automation. Replaying a committed submission
retains one run. To test a form rule, submit the saved form and open run history.

Proof extends `tests/user-automations.mjs`'s existing `[AUTO-USER-001]`
registration with `[AUTO-USER-002]`, through
`tests/helpers/automation-trigger-journey.mjs`. One fixed-clock data-driven
journey covers named/unrelated/no-op changes; each of the five schedule units
before and at its boundary, before its next boundary, after restart and after an
outage; invalid minimum/multiple intervals; and a three-days-before-Due case
with one notification and no hidden-record run, including after authority is
restored. `tests/ui-user-automations.mjs` (`[AUTOMATIONS-USER-UI-001]`), through
`tests/helpers/automation-trigger-browser.mjs`, covers the real saved schedule
summary at 1440 and 390. Providers are faked only at the network edge.
`tests/helpers/automation-form-journey.mjs` exercises the command, run history
and notification APIs through the emitted Worker. It checks that a form from
another base is indistinguishable from a missing form and that a late commit
failure rolls back both the record and its capture. The browser suite uses
`tests/helpers/automation-form-browser.mjs` to select a form, edit the saved
trigger to select a different form, submit it and read the completed run at
1440, 390 and 320 pixels.

Defaults ADOPTED: missed slots coalesce, never replay in a burst; minimum interval
15 minutes; workspace time-zone calendar dates; explicit readable schedule
record; one identity for a repeated local slot; skip nonexistent monthly days;
current installation-owner approval only. No role-matrix text changes.

Gap: view enter/leave triggers (the current event capture has no retained
before/after view-membership snapshot), button pressed,
inbound signed webhook and inbound email; definitions in base exports (the base
transfer door currently excludes automations), builder editing of selected-field
updates, schedules and date offsets, and builder testing of configured triggers.
Remaining proof includes the broader DST/nonexistent-day, write-only actor and
field-type matrix, large backlogs, hosted limits and disabled restores of the
new triggers. Write-grant and creator/base-owner authoring remain under the
existing authority and AUTO-USER-009 boundaries.
