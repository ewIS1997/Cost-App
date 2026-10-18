# RFI Page Revision — Execution Checklist

Read `SMART-RFI-IMPLEMENTATION-PLAN.md`. Preserve existing unrelated work and Reports Remarks. The app must remain offline. Do not claim automated checks passed during a manual-only execution.

## Fixed requirements

1. Screen and print columns: Serial / Technical Discrepancy-Inquiry / Client Response.
2. The inquiry stores rich text, image blocks and bounded Excel table blocks. Word autocomplete is retained.
3. Client Response is saved plain text per row, blank by default, included in backups/print, and excluded from inquiry learning.
4. Existing annotations stay stored/rendered; remove authoring and editing controls. New screenshots have `annotations:[]`.
5. Remove Add Image/file picker, image width slider and image move-up/down controls. Paste screenshots. Resize through a corner handle with keyboard alternative.
6. New text/highlight color selection comes only from presets. Existing saved colors continue rendering.
7. Persist screen column widths per project; keep PDF column widths independent.
8. Dexie v12, RFI schema 4, backup schema 5. Support current legacy DB and backup versions 1–4.

## T01 — inspect current code before changes

- Check `git status --short`; do not clean/reset unrelated files.
- Inspect RFI domain/repository/migrations/validation, database, backup pages, learning, rich editor, table/page/print, image node/view and CSS.
- Trace every row creation, duplicate, delete, image commit, backup import/export and response save.

## T02 — data shape and schema upgrades

- Add bounded normalized column proportions and migration v3→v4. Convert old pixel widths to percentages totaling 100; preserve rows/serials/responses/inquiry blocks/images/annotations and supply defaults where absent. Keep v1→v2 and v2→v3 migrations chained before v3→v4.
- Add `textSize` to whitelisted rich marks and a bounded `displayWidth` to table blocks. Set `DATABASE_SCHEMA_VERSION` to 12.
- Add strict bounded rectangular table block shape. Bound rows, columns, text size and response length. Plain-text extraction includes table cell contents but never client responses.
- Ensure duplicate inquiry row gets fresh row/image IDs as already implemented and resets only its Client Response to empty.

## T03 — backup compatibility and lifecycle

- Accept JSON backup versions 1/2/3/4 and emit v5. v1 has no RFI, v2 has RFI schema1, v3 has RFI schema2, and v4 has RFI schema3.
- Validate old backups before migrating and current backups after migration. Preserve existing project/attachment validation and the JSON size limit.
- Keep import/duplicate ID remapping, workspace restore, project deletion and image blob ownership correct. Preserve saved responses and widths through project backup/restore/duplication.

## T04 — saved response and embedded table

- Render one rich inquiry cell and a regular labelled multiline response textarea per row.
- Persist response changes through the existing page-local RFI document queue. Flush on blur, print, navigation and export. Surface save failure/conflict normally.
- Render response line breaks and saved text in print projection; blank response retains useful ruled writing space.
- Remove the boxed table-card styling while preserving responsive layout and semantic table navigation.

## T05 — column resizing

- Add accessible separator controls to Serial, Inquiry and Response headers. Match Cost Load: pointer drag, keyboard arrow resize, min/max, live width value and double-click reset.
- Persist the three widths in `rfiDocuments` through the normal save queue. Apply via a single table colgroup for header/body alignment.
- Do not use persisted screen widths to size the PDF; keep controlled A4 print fractions.

## T06 — editor paste, table nodes and palettes

- Extend the editor’s local schema with table/row/cell nodes. Persist cells as whitelisted rich JSON, render them safely in editor/read-only/print.
- Paste precedence: HTML table, tab/newline Excel range, image clipboard item, sanitized HTML/plain text. Ensure one image per paste when HTML also contains `<img>`. Never load remote image URLs.
- Preserve allowed inline marks from Excel HTML. Use bounded dimensions and clear validation errors. Keep pending image preparation registered with flush/navigation.
- Keep Ghost Text/word autocomplete and phrase suggestions. Do not change Reports adapter behavior.
- Replace free-form color controls with bounded preset text/highlight swatches and clear/reset actions. Restrict pasted styles to those palettes but render legacy marks.
- Remove Add Image toolbar and upload input.

## T07 — images and old annotations

- Remove `RfiAnnotationEditor` UI and annotation edit callbacks. Retain SVG overlay rendering and stored annotation JSON.
- Remove slider and image order controls. Add proportional corner resize handle, keyboard resize, bounded width, accessible label; keep remove-image action.
- Check screen, reload and print sizes; existing annotations should remain aligned.

## T08 — output and documentation

- Print serial, all inquiry block types and saved/blank Client Response. Keep screen resizing independent from print sizing. Preserve PDF readiness gates.
- Update both RFI plan documents and `manualChecks.md` with schema 3/backup 4, responses, Excel paste, palettes, read-only legacy annotations, corner resizing, no upload UI and persistent column widths.
- Inspect changed paths and search for stale Add Image, annotation editor, image slider/order, blank-only response and old schema assumptions.

## T09 — requested verification boundary

The user will perform manual testing. Do not run tests, lint or build in this execution. Provide manual acceptance cases covering existing DB migration, old backup imports, responses/reload/restore, Excel HTML/TSV paste, screenshots, autocomplete, palette restrictions, corner resize, retained annotations, screen column resizing, offline use, A4 preview/PDF, and Reports regression.
