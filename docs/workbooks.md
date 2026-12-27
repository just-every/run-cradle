# Importing and exporting workbooks

## Update an existing table

If you are starting from scratch, open **Records → Base ▾ → New base**.
For a stock table, add Store and Item as Text and On hand as Number. Leave
**Unique value** off for Store and Item if each can repeat. Choose **Preview
schema changes**, review the table and choose **Adopt schema**.

Open the table in **Records**, then choose **Table tools → Import CSV**.
Choose a local CSV or Excel file and, for Excel, the worksheet. Before a large
update, use **Export CSV** on a view that includes the rows and fields to check.
Table imports have no whole-import Undo. Reimporting earlier values can correct
edits, but it leaves new rows in place and can overwrite later edits.

1. Map each file column to a field, or choose **Skip column**. For a weekly
   count, map Shop to Store, Article to Item and Units to On hand. Keep codes
   like `007` and `7` as text in both the spreadsheet and Cradle. Formatting a
   number to display extra zeros cannot restore them as part of the code.
   Unmapped fields keep their values on existing rows. A blank cell in a
   **mapped** column can clear a value. On new rows, omitted fields take
   their defaults or stay blank. A required field without a value or default
   prevents creation.
2. Under **Match existing records by**, choose Store. Choose **Add matching field**
   and select Item. All the selected values must match the same record. A count
   for Cove item `007` can then update that row while Fern item `007` stays
   untouched. One field is enough if it identifies a row by itself. You can
   match on mapped text, number, date or select fields. A letter with an accent
   matches the same letter typed with a separate combining accent. Case,
   spaces, different accents and leading zeros in text still matter. Existing
   matching fields keep their spelling. New records use the file's spelling.
3. Enter a **Source name** and choose **Save mapping**. Next week, load the file
   into the same table and choose that name under **Use saved mapping**. Column
   order can change. If a mapped header is missing, check the file or remap
   the columns and matching fields before updating the saved mapping.
4. Choose **Preview import**. Check each store and item, the old and new values,
   and the totals for new, updated, unchanged and rejected rows. A complete
   combination that matches no record creates a row. Records absent from the file
   stay in the table. **Create every row (no matching)** is for adding rows
   deliberately. Repeating it can create duplicates.
5. Resolve questionable rows before checking **Import these reviewed changes**
   and choosing **Import records**. If you proceed with rejections, only the
   valid rows go through. Current row/field policy and record versions are
   checked again at commit. Compare the completion counts with the preview.

### Fix rejected rows

In a long preview, **Review rejected rows** brings problems together with their
source row numbers. Choose **Show all rows** to check the rest of the changes.

Choose **Compare** on a disputed row to see the original readings together
with the matching records in the table. Check your paper count before
correcting the file. Cradle leaves all competing readings out of the import.

- **Blank matching field** — Fill in the missing value in the source. Leave
  uncertain rows out until you can confirm them.
- **Duplicate in the file** — Check all the matching source rows. Cradle rejects every
  occurrence. Correct the values or supply one verified count for the pair.
- **Several matches in the table** — Filter the table by the matching values.
  If two bins legitimately hold the same item, include Bin in the file, map
  it and add it as a third matching field. Otherwise correct the table first.

Choose **Change import** to adjust the mapping or load a corrected file.
When you reload a file, you can select the same filename again. Check the
loaded filename and CSV row count or worksheet, then choose your mapping.
If you changed the matching fields, choose **Update saved mapping** to keep
the fix for next time. Importing rows alone leaves the previous mapping in
place. Preview again before importing.
With matching enabled, repeating a corrected file against unchanged records
should show those rows as unchanged. If the table changes before commit,
preview again and check the new differences.

## Import a workbook as a new base

Choose **Import a base → Excel workbook (.xlsx)** to review every worksheet as a table. The first row supplies unique column names. Cradle detects numbers, dates and times from Excel number formats, booleans and text. Formula cells use their cached results; Cradle does not execute spreadsheet formulas. Shared strings and inline text are supported. Repeated text values can propose links; duplicate target labels are reported as ambiguous.

The preview writes no records. Review table names, field types, rejected rows and proposed links, then acknowledge the review and adopt it through the existing import process. Originals and import lineage follow the same custody and erasure rules as CSV imports.

Workbook intake is bounded to 10 MiB compressed, 20 MiB expanded, 256 ZIP entries, 20 worksheets, 10,000 data rows per worksheet, 80 columns and a 100:1 decompression ratio. A refusal names the exceeded limit. Encrypted or legacy Excel files, macro-enabled `.xlsm`, malformed XML/ZIP, external relationships and formula cells without cached values must be corrected and saved as a self-contained, macro-free `.xlsx` file.

## Export a workbook

**Export workbook (.xlsx)** downloads the current view in its record and visible-field order. **Export base → Download workbook (.xlsx)** downloads the authorized tables. Numbers, dates, booleans and currency use typed cells; multi-select labels follow CSV formatting. A number field set to **Show as: Percentage** exports as a numeric cell with a percentage number format, and a percentage-formatted column imports as that field, with the value unchanged. Leading `=`, `+`, `-` and `@` in text remain literal strings and never become spreadsheet formulas. Redacted cells retain their redaction display.

## Google Sheets

For Google Sheets, create a **Google Sheets** connection in the base’s existing Connections settings using the spreadsheet ID as its account and resource. Google asks only for read-only access to spreadsheets. Select that connection in the import controls and read a snapshot before reviewing it. Cached effective values and date formats are read through Google's Sheets API. The same worksheet and mapping controls support a once-only merge, **Enable hourly merge**, and **Pause hourly merge**. The configuring owner’s current permissions are checked on every run; lost rights, invalid mappings or unavailable consent pause the schedule. An unchanged repeat changes no records. After a restore, scheduled merges are paused and you connect to Google again.

What is not available yet: a view or base larger than the import limits above cannot be exported as a single workbook, so split it first. Cradle reads a Google Sheet as a snapshot or merges it on a schedule; it does not keep a table synced to a sheet. A scheduled merge updates the records of an existing table and never creates a table.

Cradle has been tried with recorded responses from Google, not with a live Google account. The first time you connect, Google asks you to approve read access; review the preview before you adopt a Google Sheets import.
