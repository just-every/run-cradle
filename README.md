<p align="center">
  <a href="https://run-cradle.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.webp">
      <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.webp">
      <img src=".github/assets/banner-light.webp" width="100%" alt="Cradle: Everything comes together in one place. 100% free, open source alternative to Airtable and Smartsheet.">
    </picture>
  </a>
</p>

<p align="center"><a href="https://run-cradle.com">run-cradle.com</a> · <a href="https://justevery.com">Part of Just Every</a> · <a href="LICENSE">MIT licensed</a></p>

<p align="center">
  <a href="https://justevery.com/#vol-cradle"><img src=".github/assets/media/preview.gif" width="800" alt="Cradle importing a base: the Projects CSV read with six rows accepted, the import running to completed, and the imported Projects grid"></a>
</p>
<p align="center"><a href="https://justevery.com/#vol-cradle"><b>Watch the full demo</b></a> · 55 seconds</p>

<p align="center">
  <img src=".github/assets/media/flow.webp" width="800" alt="One project, Harbour Street pop-up, as a table row, a board card and its own record page">
</p>

<p align="center">
  <img src=".github/assets/media/screen-1.webp" width="800" alt="Cradle's Records page: the Projects table with linked clients, status, lead, budget and due date for six projects"><br>
  <sub>Records with linked tables, typed fields, filters and saved views.</sub>
</p>

<p align="center">
  <img src=".github/assets/media/screen-2.webp" width="800" alt="The same projects as a Pipeline board grouped by status: Planned, In progress and Done"><br>
  <sub>The same records as a board.</sub>
</p>

<p align="center">
  <img src=".github/assets/media/screen-3.webp" width="800" alt="Cradle's New task form with a task typed, a choice of linked projects, priority and due date"><br>
  <sub>And as a form people can fill in after signing in with permission.</sub>
</p>

# Cradle

Cradle is a self-hosted records workspace with manual tables, linked records,
imports and exports, Launch planning, repair workflows, automations and an
owner-controlled editor. Public source: [just-every/run-cradle](https://github.com/just-every/run-cradle).

## Run it on your computer

Use macOS, Linux or Windows with WSL2, with Git and Node 22 or later installed.
For a new checkout, clone the source first:

```sh
git clone https://github.com/just-every/run-cradle.git
cd run-cradle
```

Use the project's pinned Node 22.20.0 and pnpm 10.12.4. If you don't already
have these versions on your PATH, open a shell with both from the npm registry.
This also works in Cloud when the official toolchain download hosts are
unavailable or the system pnpm rejects dependencies allowed by the pinned one.

```sh
npm exec --yes --package=node@22.20.0 --package=pnpm@10.12.4 -- sh
```

Run these commands from the checkout in that shell:

```sh
pnpm install --frozen-lockfile
pnpm exec rer setup --owner-email owner@run-cradle.test --non-interactive
pnpm exec rer dev
```

The lockfile installs rer 0.2.190. This guide uses `rer` as shorthand for
`pnpm exec rer` from the checkout. If you have the pinned CLI on your PATH,
you can use it directly.

Explicit setup prepares the local owner, migrations and private settings, then
exits. Use it on a fresh checkout or after reset/import when you want to choose
the local owner. The public Rer launcher can also prepare a default local
owner on its first start. The example email is for local use. To supply the
workspace name, timezone and currency at the same time, save a private
`answers.json` file (mode 0600), for example:

```json
{"OWNER_EMAIL":"owner@example.com","OWNER_NAME":"Owner","WORKSPACE_NAME":"My records","WORKSPACE_TIMEZONE":"America/New_York","WORKSPACE_CURRENCY":"USD"}
```

Run `rer setup --answers .private/answers.json --non-interactive` in place of
the owner-email command. Save the file in `.private/` and pass its path
relative to the checkout.

An installer that already knows the company can supply a `company` object in
the same file. Cradle uses it to name and localize the workspace, give signed-out
visitors the company's public contact details, and fill a private records base
for the first owner. See [company setup](docs/adapting-cradle.md#start-with-company-answers).

After setup, `rer dev` prints `RER_READY` with its local URL, `RER_SIGNED_IN`
and `RER_OPEN`. Open the `RER_OPEN` URL on this computer. It carries this
checkout's dev key in its fragment, so handle it as a credential.
`rer dev --stop` stops the app. Starting it again keeps your data and owner.

Use `rer dev --as` to switch between the owner, signed out and the personas
`admin@dev.localhost` and `member@dev.localhost`; `rer dev --as PERSONA` starts as
one of them or `signed-out`. `rer dev --login` is an alias for the same automatic
owner sign-in; open its `RER_OPEN` URL. No email is sent locally. Keys minted in a
dev session work only with this checkout's dev key and never travel in an export.
Setup answers name the workspace, its timezone and currency, so the owner opens
straight into the app. An installation configured without them asks at `/setup`
first; other app routes take you there until completed. Settings remain editable.
Dev serves source with HMR. `rer preview` serves a fixed production build using
the same data. Choose a loopback port with `--port`; an occupied port fails.
`rer install` (or `pnpm install --frozen-lockfile`) installs the pinned
dependencies on their own; there is no install lifecycle hook.

Managed Configure reads `management/integration/deployment-spec.json` and the
digest-bound `rer-setup-managed.json` directly from this repository. The hosted
form offers Resend or SendGrid and requires its verified sender and API key;
local setup sends no external email. After changing build configuration,
migrations or setup fields, run `pnpm build:app && pnpm deployment:spec` and commit
the generated spec, hosted manifest and `rer-project.json`. CI checks for drift
with `pnpm check:deployment-spec` after building.

Stop the app and verify:

```sh
rer dev --stop
PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright install chromium
rer verify
```

Local verification checks product types, real Worker/D1 flows, browsers, the
command contract, Base copies and DB/FILES movement, within a 200-test seed
budget. Push CI runs these in parallel shards; the slow installer and portable
fresh-clone journeys run on release tags and nightly. See the
[verification guide](docs/verification.md) for the split and timing evidence.
The isolated Docker runner described in
[authoring](authoring/README.md) has a separate operational acceptance path.
No provider credentials are needed for local use.

## Use Cradle on a phone

Open **Notifications** to install Cradle or turn on alerts for this device. On
iPhone and iPad, add Cradle to your Home Screen and open it there before enabling
alerts. Device alerts open the signed-in inbox. If you restore to a fresh
installation, enable notifications again on each device.

In a record editor, use **Take photo** in an Attachment field, then upload and save.
Use **Scan** in a Barcode field to fill it with a barcode or QR value. From a record
view, choose **Table tools → Find → Scan to find a record** to match a code in the
visible, readable Barcode fields. You can scan a saved image as well.

Use the whole-installation archive in Settings to export captured photos with
their records. A schema-only base export is available for copying the structure.

## Share a record form

Configure a Cloudflare Turnstile widget for the installation hostname with
pre-clearance disabled. Set
`TURNSTILE_SITE_KEY` as a Worker variable and `TURNSTILE_SECRET_KEY` as a Worker
secret. The form owner can open a table's **Forms** menu and select **Publish**,
then copy the public link. **Close** stops submissions and **Rotate** replaces
the address immediately. Publish again after closing a form or editing the saved
form or its table schema.

A signed-out visitor can prefill answers with URL parameters such as
`?prefill_Request=Order%201042`. Use the exact form label or the field ID after
`prefill_`. Repeat the parameter for multiple selections and use option IDs for
select fields. Cradle applies the form's visibility rules to prefilled answers.
The browser contacts Cloudflare when the visitor chooses to continue to verification.
Each IP can open up to 30 form pages and make up to 30 submission attempts per
minute, with a five-attempt limit on each form. Responses are limited to 64 KiB.
Include every required table field in the public form. Attachment, linked-record
and person fields are available on signed-in forms.

## Adapt it to your business

Use the [adaptation guide](docs/adapting-cradle.md) to set the installed brand,
add a records template and carry a business field through search and export.
The [Northwind Freight example](src/ext/examples/northwind-freight/README.md)
includes a repeatable local check.

## Reset and move data

For recurring full or incremental CSV exports, see
[Exporting to your own bucket](docs/exporting-to-your-own-bucket.md).

In Settings → **Export your installation**, choose **Prepare archive**, wait
until it is verified, then **Download verified archive**. The `.rer` download uses
the same format as `rer export`; keep your source checkout separately. See
[installation archives](docs/installation-archives.md) for restoring a download.

For the command-line path, stop dev/preview first. Keep the archive outside the
reset inventory:

```sh
rer export --output exports/workspace.rer
rer reset --yes
rer import --input exports/workspace.rer --yes
rer setup --owner-email owner@run-cradle.test --non-interactive
rer dev
```

Setup recreates local configuration and the local owner after import. Use your
preferred local owner email in the setup command.

Import requires an empty destination and explicit confirmation. DB business
cells, including recomputed generated columns, and FILES bytes/metadata transfer.
Credentials, sessions and private settings do not. Imported definitions
and effects are held or disabled until separately approved. See
[installation archives](docs/installation-archives.md) for the exact policy.
Reset removes only inventoried local data, settings, owner and drafts;
source, dependencies, exports and deployment receipts survive.

## Build and host

Managed hosting sends sign-in and automation email through Run Edit Run; no
mail provider account or API key is needed. Free and Assisted hosting use your
Cloudflare account and can use Resend or SendGrid for email. Before
deploying, create an owner-only file outside this checkout, following the
[complete hosting instructions](docs/installation.md#host-it-online). Set
`OWNER_EMAIL` to an address you can receive mail at, and supply `MAIL_PROVIDER`,
`MAIL_FROM`, and your provider key as both `MAIL_PROVIDER_API_KEY` and
`MAIL_API_KEY`. Deploy does not ask setup questions.
To have the owner's own tables ready when they first sign in, name starting
templates in the same file: `WORKSPACE_TEMPLATES=projects,inventory` (IDs: `crm`,
`projects`, `inventory`, `vendors`, `assets`, `events`, `field-operations`,
`content`, or one your copy registers in `src/ext/installation.ts`).
Each becomes a base the owner owns, made with the owner's first signed-in session
(set it before that; a later change adds nothing). An unknown ID, or a template
that does not build a valid base, fails the deploy's health check, naming it.
Always pass this file: otherwise a new deployment may copy the local trial owner,
`owner@run-cradle.test`, which cannot receive sign-in email.

```sh
rer deploy --environment production --env-file "$HOME/cradle-production.env" --dry-run
rer deploy --environment production --env-file "$HOME/cradle-production.env"
```

Dry-run builds and validates locally without provider calls. Deployment creates the
resources, applies migrations, uploads the app and checks health, then claims the
hosted owner. With mail configured, open `/signin` on the hosted URL and use
the emailed link. To deploy without a mail provider, set `MAIL_PROVIDER=none`
in the environment file and omit the mail sender and credentials. After
deployment, run `rer signin --env-file "$HOME/cradle-production.env"` from the
same checkout with its Cloudflare credentials, then open the one-time link it
prints.
A deployment must complete owner claim before sign-in works. If deploy reports an
incomplete owner claim, resolve the reported cause and complete deployment first.
See the [Business agent door](docs/agent-door.md) for pairing and policy and
the [agent tool catalogue](docs/agents.md) for scopes and tools.
Repeat deployment keeps the existing owner and secrets; changing `OWNER_EMAIL`
in the file alone does not replace that owner.
A push to public main redeploys the marketing site; it does not deploy your app.

To update, preserve customisations, merge source updates, run `rer install` and
`rer verify`, then deploy with the same environment and private file. Keep
`.rer/deploy` records for updates and removal. To delete the hosted
installation **and its data**, first keep any exports you need, then run:

```sh
rer deploy --environment production --env-file "$HOME/cradle-production.env" --remove --yes
```

`rer deploy --remove --yes` uses production by default. Rer removes the resources
listed in that environment's deployment record and checks that they are gone.

For a local source export, run
`rer release --repo . --output ../cradle-export --clean-history`.
Release never pushes or deploys. Use `describe` for commands and flags, `doctor`
for local prerequisites, and `check --profile first-party` for the read-only
contract check before dependencies or configuration exist. Before the first
`rer dev` (including after reset/import), `doctor` can exit 3 for local inputs
that `rer setup` will create; this alone does not mean an imported archive failed.

[CONTRACT.md](CONTRACT.md) records product guarantees; [BASELINE.md](BASELINE.md)
records security and operational requirements. [The verification guide](docs/verify.md) describes
the local checks and external receipts. Hosted management, live provider delivery and owner
account commissioning require their own actual installation proof.
