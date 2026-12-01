# Kettle & Crumb

Kettle & Crumb is an independent Auckland bakery supplying 40 cafés.
The wholesale desk enters café orders, and the dispatch coordinator reads
the daily queue by delivery run. Supplier costs live in a separate owner base.

## Adapt a disposable Cradle checkout

Use a worktree with its own local state and install the
[pinned checkout tools](../../RUN-LOCALLY.md#start-from-an-existing-checkout).
From the worktree root, apply the patch. It changes the installed workspace
name, the operator wordmark, sign-in copy and the apricot accent (`#efaa68`).
The sign-in wording overlaps the 0.6.0 release and gives the upgrade rehearsal
a real conflict.

```sh
git apply --check examples/kettle-and-crumb/branding.patch
git apply examples/kettle-and-crumb/branding.patch
```

Create the private directory with `install -d -m 700 .private`. Save these
fictional setup answers as `.private/answers.json` with mode 0600 in the
adapted checkout.

```json
{
  "OWNER_EMAIL": "owner@kettle-and-crumb.example.test",
  "OWNER_NAME": "Aroha Taylor",
  "WORKSPACE_NAME": "Kettle & Crumb",
  "WORKSPACE_TIMEZONE": "Pacific/Auckland",
  "WORKSPACE_CURRENCY": "NZD"
}
```

From the adapted checkout, with the toolchain from `package.json` on your PATH:

```sh
pnpm exec rer setup --answers .private/answers.json --port 8791 --non-interactive
pnpm exec playwright install chromium
pnpm exec rer dev
```

The script uses the normal manual Records schema and admission flows. It creates
**Wholesale dispatch → Café orders**, adds **Delivery run** (Central isthmus,
North Shore or East Auckland), and defaults the required **Dispatch stage** to
**Awaiting bake list**. A new café order therefore goes into the bake queue until
someone moves it to **Ready for loading**. The default is stored in the native
table schema and applies when the caller omits the field.

From a checkout with this example and its dependencies installed, run the script
against the running dev checkout. Use the directory containing its local
configuration and its plain loopback origin. The script uses the existing
private local dev sign-in helper for separate owner and member sessions.

```sh
node examples/kettle-and-crumb/rehearse.mjs prepare . http://127.0.0.1:8791
```

Prepare once on a disposable installation without the two example bases. It adopts two base schemas, saves a
synthetic order and packing-note file, and assigns the local member the
**read-only** role for Wholesale dispatch. It checks the signed-out Lobby
and sign-in page, workspace settings, the original order, packing-note checksum,
default, current-view CSV columns, and delivery run search through the member's browser. It also checks that the member cannot
discover Bakery office, create an order, or start a whole-installation archive.

The equivalent owner workflow is available in Records. Create the bases,
choose the Single select field type, and under field validation select **Use a
default for new records** for Dispatch stage. In the grid, leave Delivery run
visible, use **Find in view**, and use **Export CSV** to export the visible
columns. See [teammate access](../../docs/team-access.md) to grant the role.

## Rehearse backup and upgrade

Use the [installation archive runbook](../../docs/installation-archives.md)
to export and import into a fresh adapted checkout. Launch it as the original
owner at a different port if both copies are running. Run `restored` in place
of `prepare` against the destination. It checks the existing order and file,
verifies the member must be granted access again, and creates a fresh test
order to check that the workflow default survived.

For a source upgrade, follow the [adapted-checkout upgrade guide](../../docs/upgrading-an-adapted-copy.md).
Keep the original data and source revision available. Run `verify` in place
of `prepare` after merging and migrating an existing installation. A regular
in-place source upgrade should keep the existing base role, while the
`restored` mode covers a fresh restore with explicit readmission.

## What changed in the rehearsed upgrade

The 0.5.0 to 0.6.0 source merge carried the bakery's configuration, colours,
and example files without conflicts. The sign-in renderer and
`sources.lock.json` conflicted. Resolving the renderer kept the bakery copy
and the release's mail-off instructions. The lock was regenerated after the
source and generated contract views were resolved.

All six new migrations applied to the existing local database. The open order,
packing note checksum, dispatch default, CSV and read-only teammate still
passed the example checks after the upgrade. A separate restore from a 0.6.0
archive recovered the workspace settings and packing-note bytes, applied the
default to a new order, and kept the teammate's access suspended until the
owner explicitly granted it again.
