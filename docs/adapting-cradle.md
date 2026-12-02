# Adapt Cradle to a business

Start with the [checkout bootstrap](../README.md#run-it-on-your-computer).
Use a fresh local checkout when trying a different company's setup answers.
Once you have data, edit workspace details in Settings and adopt schema changes
through Records.

## Start with company answers

Save a mode-0600 file at `.private/answers.json` in a fresh checkout. For example:

```json
{
  "OWNER_EMAIL": "owner@example.test",
  "company": {
    "name": "Cedar Cycle",
    "timeZone": "America/Denver",
    "locale": "en-US",
    "currency": "USD",
    "about": "Bicycle repair and tune-ups.",
    "email": "service@example.test",
    "website": "https://example.test",
    "offers": [{ "name": "Commuter tune-up", "price": 95, "minutes": 60 }]
  }
}
```

Run `rer setup --answers .private/answers.json --non-interactive`, then
`rer dev`. Use only company description, website, email, phone and address
that are approved for public display. Setup saves company answers in source as
well as preparing the local installation. Keep the checkout private if the
offerings contain internal information. Offering prices use the company
currency and must fit its minor-unit precision. Setup rejects amounts that
would need rounding.

Signed-out customers can use the official contact details at `/`. The first
owner opens `/app` with **Customer requests**, a private base with the supplied
offerings or a company profile row. Open **Requests** to log work with the
**New customer request** form and link it to an offering. Owners can invite
staff and grant the required base role through Cradle's normal controls. Use the
public form publishing flow when you want direct submissions from customers.

An explicit `WORKSPACE_TEMPLATES` list takes precedence over the default base.
An `installedBrand` in source keeps its Lobby. Later setup runs preserve the
original staged content and the owner's live records. People and hours are not
used by the starter base.

## Name and brand the installation

In [src/ext/installation.ts](../src/ext/installation.ts), export an
`installedBrand` with the business name, a hex accent such as `#1b5276`, and
one sentence describing what people sign in to do. It controls the installed
Lobby and sign-in copy, document title and primary public action colour.
Set `WORKSPACE_NAME`, `WORKSPACE_TIMEZONE` and `WORKSPACE_CURRENCY` in the
private setup answers to name and localize the persisted workspace. The
workspace name in Settings supplies the sign-in eyebrow and workspace title
once saved. The static Cradle run site uses its own seed configuration.

## Add the business's records and default workflow

To adapt an existing base, open **Records**, then use its schema builder to add
a typed field. For a repeatable starting base, export an `ownerTemplates`
array from `src/ext/installation.ts`. A template supplies a unique lowercase
hyphenated ID, name, description and a `tables(appId)` function. The
[template helpers](../src/ui/records/schema/template-fields.ts) build fields,
select options and table IDs. Put the primary field first. Use
`defaultValue` for new records, with the option's ID as the value of a select;
the UI, search and CSV display its label. A default supplies an initial value
and can be changed on a later edit. In the schema builder, use **Use a default
for new records** on the field to set the same rule.

On a fresh installation, set `WORKSPACE_TEMPLATES` to the template ID in
your private setup answers. The first owner session adopts the base through
the normal schema preview and adoption flow. In a workspace that has already
been opened, go to **Records → New base → Start from a template** to preview
and adopt it instead. Existing bases are independent of the template after
adoption. Change them through the schema builder.

With the owner signed in, create a record, read the new field in the grid,
search for its label through **Search all bases**, and download a CSV from
the view's export menu. When scripting the API, look up the table by schema ID
or label. View CSV includes the visible columns. When importing it into an
equivalent table, map each editable field and review the errors and warnings
before committing. The preview identifies skipped filled columns and ambiguous
blank text or selection cells. Equivalent tables recompute lookups. Use
native base JSON to retain the schema and exact values with the data.

Stage your new source files, run `pnpm source:lock`, and commit the updated
`sources.lock.json` with your customization. Run `pnpm source:check` to
check that the lock describes the resulting checkout.

[Northwind Freight](../src/ext/examples/northwind-freight/README.md) is a worked
example with setup answers and a repeatable local check.
