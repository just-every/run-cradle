# Record automations

Open **Automations**, select an application and record type, and create a record
automation. Under **When**, choose **A record is created**, **A record is updated**
or **A form is submitted**. For a form trigger, choose a **Saved form** for the
selected record type. It runs each time that form successfully creates a record.
Add ordered actions such as notifying a member, emailing a member, updating a
field, creating a record, sending a signed webhook or posting a Slack message. Approve the automation
for up to 30 days. Save again to renew or edit it. Disable cancels queued runs and
stops further actions. Existing runs keep the definition version captured when
their triggering change committed.

In the definition editor, use **Add conditional step** to run actions when the
trigger record matches a filter. Use **Add branch** for up to ten ordered paths.
The first matching path runs, with an optional **Otherwise** path when none
match. Use **Add repeat** to filter records in the selected table and run actions
on each match. Each run can select up to 1,000 records across its repeats, and
run history shows the outcome for each selected record.

Choose **Create record** to add a row to a table in the same base. Map each
required field without a default, and use **Add field mapping** for any other
fields. Each mapping can use a fixed value or copy a compatible field from
the triggering record as it exists when the action runs. The destination's
normal defaults, validation and access rules apply. Choice fields can be
copied when each source option has a distinct destination option with the
same identity or exact label. After a successful run,
select **Open created record** in its history to view the new row.

Run history shows each action and its final outcome. Email raised during the
workspace quiet hours (18:00–08:00 by default, in its timezone) is shown as
**Held** with the release time. It is sent when quiet hours end, after current
authority is checked again. Later ordered actions wait with it. Current owner, policy,
record, credential and recipient authority is rechecked before effects. A member
must still be able to read the triggering record to receive a notification or
email. Message text is an explicit literal; there is no executable template or
arbitrary code. Updates to read-only or computed fields are refused. A causal
chain cannot execute the same automation again; suppressed runs remain visible.

Email needs the installation's configured verified mail sender. Local use has
no captured-mail inbox or outbox page; in-app notifications work without email. Webhook bodies contain the
record reference, event, version and delivery identity, rather than record field
values. Slack sends the owner's explicitly approved literal message.

Save an HTTPS receiver in the action editor. Its URL and signing key are
encrypted at rest. Copy the webhook signing key when first shown; it cannot be
recovered later. Saving a new destination rotates the configuration. Your receiver
verifies each delivery's signature with the `verifyWebhook` function that ships
in your installation's source (search it for `verifyWebhook`), using the
original body bytes, the key decoded from base64url, the application ID as
`tenant` and the saved destination ID. The `webhook-*` headers bind the body,
event, tenant, destination, delivery ID and timestamp. Keep the delivery IDs you
have accepted so your receiver can ignore duplicates. A changed body or
destination fails verification.

An **Unknown** action may already have been accepted. The automation does not
resend it. Check the receiver's delivery receipt before taking further action.
Failures before dispatch and rejected responses are recorded separately.

## Scheduled Launch actions

In Automations, open **Launch scheduled automations** and choose **New scheduled
automation**. Select a Launch campaign, a daily or weekly time in the workspace
timezone, and an activity, notification or email action. Create a Launch campaign
in Records first if the list is empty. The monitor shows the readable schedule
and run history. Scheduled email observes quiet hours too; authentication email
and the shipped weekly digest keep their existing exceptions.

## Trusted egress relay

Webhook and Slack actions require an operator-owned HTTPS relay. Set
`EGRESS_RELAY_URL` to its exact `/v1/deliver` endpoint and keep a random credential
of at least 32 characters in `EGRESS_RELAY_SECRET` on both Cradle and the relay.
The installation's managed `CONNECTION_ENCRYPTION_KEY` encrypts destinations.
Run setup after upgrading to generate that private key if it is missing.

The supplied source command runs a loopback listener behind the operator's
HTTPS reverse proxy:

```sh
pnpm run egress:relay
```

Load the relay credential through the process's private environment and use
`EGRESS_RELAY_PORT` to choose its loopback port (default 8789). The command does
not create hosting, certificates or a deployment. Stop it with Ctrl-C.

The real relay uses the pinned transport bundled with Cradle (`NodePinnedTransport`): it validates all
DNS answers, pins a public address to verified TLS, permits HTTPS only, and never
follows redirects. Destination requests are limited to 1 MiB, responses to
64 KiB, and DNS/transport phases to five seconds each. Relay input is bounded to
2 MiB and 15 seconds; Cradle's fixed relay fetch has a 15-second abort and a
bounded streamed response. Missing or invalid configuration is a visible failure
and never selects an ordinary direct-fetch alternative. Relay provisioning and
live receiver acceptance belong to the operator.
