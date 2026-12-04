# Cradle: agent instructions

Cradle is a Run Edit Run seed at just-every/run-cradle with the run site run-cradle.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Cradle

- Use the pinned Node and pnpm versions in `package.json`. After installing
  dependencies, `rer` can be run as `pnpm exec rer`.
- Read [the product contract](CONTRACT.md), [the baseline](BASELINE.md) and
  [the adaptation guide](docs/adapting-cradle.md).
- Set `OWNER_EMAIL` and use `company.name`, `company.timeZone` and
  `company.currency` for the workspace. Optional `about` and contact details
  appear publicly at `/`. `offers` seed the private **Customer requests**
  base. See `src/first-run.json` and use public-approved contact details.
- Use `WORKSPACE_TEMPLATES` for explicit first-owner template IDs from
  `src/ext/installation.ts`. For a workspace in use, adopt changes through
  Records and keep the IDs of existing bases, tables, fields and records.
- Keep owner, operator and agent access under current native authority. The
  [agent catalogue](docs/agents.md) describes Business scopes and tools.
  Business agents can prepare private views. Publishing and sharing require
  native authority, as do record changes and schema adoption. Keep private
  data, provider credentials and setup links out of Git and client bundles.
- Enter `offers[].price` in major units of `company.currency` in setup
  answers. Preserve stored currency and integer minor units when changing
  display settings.
- Exercise changed journeys on the local Worker. Stage intended source
  files, regenerate the contract views after contract edits and run
  `node scripts/edition-authoring/cli.mjs lock` after the last source edit.

Lander-Regenerate: node src/base/contract-docs.mjs write
