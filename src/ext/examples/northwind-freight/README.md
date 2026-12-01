# Northwind Freight

Northwind Freight is an invented 60-truck carrier based in Columbus, Ohio.
Dispatchers record regional loads and choose Dry van, Refrigerated or Flatbed
equipment. Each load has a unique reference. New loads start at
**Awaiting dispatch**. Filter the Loads table by that status to see work
waiting to be assigned.

Use a fresh checkout and complete the dependency-install step in the
[checkout bootstrap](../../../../README.md#run-it-on-your-computer).
Replace the contents of `src/ext/installation.ts` with this one line to enable
the example in that checkout:

```ts
export { installedBrand, ownerTemplates } from './examples/northwind-freight/index.ts'
```

Save these example answers in `.private/northwind.json` with mode 0600:

```json
{
  "OWNER_EMAIL": "dispatch@northwind.example",
  "OWNER_NAME": "Northwind Dispatch",
  "WORKSPACE_NAME": "Northwind Freight",
  "WORKSPACE_TIMEZONE": "America/New_York",
  "WORKSPACE_CURRENCY": "USD",
  "WORKSPACE_TEMPLATES": "northwind-loads"
}
```

```sh
pnpm exec rer setup --answers .private/northwind.json --non-interactive
pnpm exec rer dev
```

Visit the loopback URL from `RER_READY` while signed out to see the blue
sign-in action and Northwind copy. Open `RER_OPEN` privately to enter as the
owner. In **Records → Freight dispatch → Loads**, create a load from Columbus
to Toledo with Equipment type set to **Refrigerated**. Leave Dispatch status
at its suggested value. Confirm **Awaiting dispatch** in the grid, search for
**Refrigerated**, and export the view to CSV. The exported row should contain
both labels.

To repeat the smoke test on an isolated Worker and D1 instance, stop dev and
run these commands with the example still enabled. The check also imports the
export into an equivalent fresh table and compares every field:

```sh
pnpm build:app
node --import ./tests/helpers/typescript-loader.mjs src/ext/examples/northwind-freight/verify.mjs
```
