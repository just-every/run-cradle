# Northwind Freight

Northwind Freight is a fictional 60-truck regional carrier based in Columbus,
Ohio. Dispatchers use a **Loads** table to track freight between Ohio terminals
and relay points. A service lane guides routing and shift handoffs. New loads
start **Awaiting dispatch** until a dispatcher assigns them.

## Try it locally

Use a fresh checkout for this walkthrough. The commands update three
installation-owned inputs. In an existing adaptation, merge the settings and
register the additional template by hand.

Follow [Start an existing checkout](../../README.md#start-an-existing-checkout)
through the Chromium install. Inside that pinned shell, run these commands
from the repository root before the first setup.

```sh
cp examples/northwind-freight/config.ts src/ext/config.ts
cp examples/northwind-freight/record-templates.ts src/ext/record-templates.ts
git apply examples/northwind-freight/theme.patch
mkdir -p .private
cradle_answers=$(mktemp .private/northwind-answers.XXXXXX)
install -m 600 examples/northwind-freight/answers.json "$cradle_answers"
pnpm exec rer setup --answers "$cradle_answers" --non-interactive &&
  rm -f "$cradle_answers" &&
  pnpm exec rer dev
```

The answers use a fictional owner address, Eastern time and USD. Keep the
`RER_OPEN` address private and open it on the computer running dev. The first
owner session makes **Dispatch loads** available under **Records**. In an
already configured workspace, use **Records → New base → Start from a
template → Use Dispatch loads** instead. Update the workspace name and timezone
in Settings if you also want to adopt the example's installation details.

## Check the dispatch workflow

1. Open the owner's private `RER_OPEN` in a separate browser context and use
   **Sign out** in the account menu. Visit the server's root and `/signin` in
   that context. Look for **Northwind Freight** and a blue Lobby action. The
   owner navigation also says **Northwind Freight**. Rer adds a **Dev** label
   and shows the development persona selector on sign-in.
2. In **Dispatch loads → Loads**, create **NW-1042** with service lane
   **Cleveland lakefront**. Leave the dispatch status at **Awaiting dispatch**.
   Create **NW-1043** with **Dayton relay** and explicitly choose **Assigned**.
   Verify both lanes and statuses in the grid.
3. Open global **Search** and search for **lakefr**. The result should identify
   **NW-1042**, even though the search term appears only in its service lane.
4. Choose **Table tools → Export CSV**. Check the **Service lane** and **Dispatch status**
   columns for the labels on both rows.

Stop dev with `pnpm exec rer dev --stop` and start `pnpm exec rer preview`.
In a fresh browser context, open `/signin` on the preview origin and check the
Ohio dispatch guidance on the installed sign-in page. Stop the preview with
`pnpm exec rer preview --stop`. See the
[adaptation guide](../../docs/adapting-cradle.md) for which settings apply to
existing installations.

From the pinned shell, run the schema rehearsal for adoption, create, list,
search and CSV.

```sh
node --import ./tests/helpers/typescript-loader.mjs --test examples/northwind-freight/verify.mjs
```
