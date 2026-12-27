# Cradle documentation

Cradle is a self-hosted records workspace for one business: tables and typed fields, linked records, forms and saved views, in a private workspace you run and change yourself.

## Build a base

Open **Records → Base ▾ → New base**. Start from one of the nine templates (Customer relationships, Launch readiness, Project tracker, Inventory and orders, Vendor and contract register, Asset and equipment register, Event planning, Field operations tracker or Content production) or name your own tables and fields. **Preview schema changes** shows what will change before you adopt it, and you can edit the schema later the same way.

## Work with your records

Each table opens as a grid. Filter, sort and group it, choose its visible columns and save the result as a view. Add and edit records in place, link them to records in other tables, and export the current view as CSV.

## Bring your data in, and take it with you

- [Update an existing table from CSV or Excel](workbooks.md#update-an-existing-table) with **Table tools → Import CSV**. You can match on several fields and save the choices for next time.
- [Importing a base](importing.md) brings in CSV files from another tool, or a Cradle base JSON file.
- [Leaving and coming back](leaving-cradle.md) covers the base JSON download, the CSV set and the current-view CSV.
- [Installation archives](installation-archives.md) move a whole installation between computers.

## Connect it to your other tools

- [Record automations](user-automations.md) notify, email, update a field, send a signed webhook or post to Slack when records change.
- [The API](api-v1.md) reads and writes records with keys you issue in **Settings → API keys**.

## Run it yourself

[Install](install.md) walks through running Cradle on your computer and hosting it in your own Cloudflare account.
