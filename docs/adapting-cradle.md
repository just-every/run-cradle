# Adapt an installed Cradle workspace

Start with the [pinned checkout setup](../README.md#start-an-existing-checkout).
If you want to rehearse automatic template adoption, install the dependencies
and Chromium, then follow the example before running setup or signing in.

## Name and style the workspace

Set the durable name, IANA timezone and currency with `WORKSPACE_NAME`,
`WORKSPACE_TIMEZONE` and `WORKSPACE_CURRENCY` in the initial setup answers.
For a workspace already in use, edit those values in Settings.

In [src/ext/config.ts](../src/ext/config.ts), set `productName` for the installed
Lobby, document title, sign-in and navigation lockups. Set `workspaceName` for the
fallback before the installed workspace name can be read. Set `signInMessage`
for instructions on the installed `/signin` page. Check that copy in
`rer preview`. Dev serves its own persona selector at that address.
`landingMessage` controls the separate run site's marketing copy.

Set the hex colors `--rer-accent` and `--rer-accent-text` in
[public/rer-theme.css](../public/rer-theme.css). Use literal hex values to
stay within the installer theme grammar. The Lobby and the app use the same
accent for primary actions. Check text contrast in both button states. The
shared mark and ribbons use their own artwork. Restart dev to check the branded
installation, and check the operator navigation at desktop and phone widths.

## Add a field and a workflow default

For a base that already contains company data, open **Records**, open the base
and choose **Edit base schema**. Add a typed field, configure its validation and choose
**Use a default for new records** in its field options. Review the schema
impact and adopt the change. Defaults apply when a new record omits the field.
They leave earlier records as they were.

To repeat a new base across installations, add a typed entry to
[src/ext/record-templates.ts](../src/ext/record-templates.ts) using the
`records.templates.v1` contribution. Give it an ID
distinct from every other template. Its `tables(appId)` function can use
[`newField` and `templateFields`](../src/ui/records/schema/template-fields.ts)
for fresh IDs, select options and linked tables. For a select default, use the
chosen option's ID in `defaultValue`. People see its label.

The same registry supplies the **Start from a template** picker and the setup
check. To preinstall a template, set `WORKSPACE_TEMPLATES` to its ID before
the first owner session, in local setup answers or the hosting environment.
That session adopts the schema once. In an existing workspace, use the picker
to create a new base from it. Template changes apply to future adoptions.
Change an existing base through its schema editor.

## Verify the business workflow

Create a record, check the company field in the grid, find the record using a
word from its select label in global **Search**, and choose **Table tools →
Export CSV** in the view.
The export includes fields visible in that view. To check the workflow, create
one record using its default and another with a different allowed value. A
Records view CSV uses unquoted empty cells for null and quoted empty cells for
empty text. Older view exports wrote both alike. Use a fresh export to preserve
that distinction on re-import. The
[Northwind Freight example](../examples/northwind-freight/README.md) supplies
concrete inputs for those checks. Finish with the
[quick local checks](verification.md#quick-local-checks).
