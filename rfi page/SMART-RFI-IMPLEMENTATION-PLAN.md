# RFI Page — Screen Fit and Authoring Polish

This specification reflects the latest RFI page revision. Keep the app offline, preserve project ownership/backup behavior, retain Reports independence, and leave existing RFI content intact.

## Screen and print behavior

- The three-column screen table fills the available page width. Serial, Inquiry and Client Response widths are persisted as percentages that total 100%. Header separators resize a **shared boundary**, reallocating width only between adjacent columns; the total never grows or scrolls horizontally. The header remains sticky below the app top bar during page scroll.
- Inquiry row height follows its text, pasted table and images. Client Response textarea grows with typed/pasted content; an empty response has a compact usable minimum. The editor toolbar is a slim single-row strip.
- Inquiry text has three saved inline sizes: small, medium and large. They affect only selected/new inquiry text, including supported text in Excel tables. Client Response and Reports Remarks are unaffected.
- Pasted Excel tables fill the inquiry region by default and carry a bounded relative width (`displayWidth`). A corner handle and keyboard alternative resize them; the outer RFI table remains 100%-wide. PDF rendering honors the saved relative width, capped at the inquiry cell.
- Print keeps fixed, readable A4-landscape column proportions, independent from screen widths. Populated Client Response text is printed with preserved line breaks; empty cells retain blank ruled writing space.

## Authoring and content contract

- Three data columns: Serial, Technical Discrepancy / Inquiry, Client Response. The inquiry remains one rich cell per row and continues using the shared Smart Writing editor/word autocomplete.
- Client Response is editable, saved plain text per row, initialized to empty; it is backed up/restored and printed, but is never inquiry autocomplete material.
- Clipboard precedence: HTML table, TSV grid, screenshot clipboard image, sanitized rich HTML/plain text. Preserve permitted inline marks in Excel cells. Bound pasted table size; reject oversize data visibly. Never fetch remote images or retain arbitrary HTML.
- Image paste remains the image insertion route; no Add Image or upload button. Resize a selected screenshot proportionally at its corner. Remove image move-up/down actions. Existing annotations remain stored and display-only; no annotation authoring/editing UI. New images use an empty annotations array.
- Text/highlight formatting offers only curated palettes for new operations. Previously saved colors are still displayed.

## Stored model and compatibility

```text
rfiDocuments (projectId key):
  { projectId, schemaVersion:4, revision, updatedAt,
    columnWidths:[serialPercent,inquiryPercent,responsePercent],
    rows:[{ id, position, createdAt, updatedAt, serialOverride,
            clientResponse:string,
            cells:{ inquiry:{ blocks:[text | image | table] } } }] }

automatic serial = String(position + 1)
table block = { type:'table', displayWidth:40..100,
                rows:[[richTextCell,...],...] }
image blob store unchanged; old annotations remain attached to image blocks
```

Validate total column widths as 100%, cell/table dimensions, inquiry rich JSON, response text bounds, serial uniqueness, image ownership and old annotation shape. A duplicated row receives a fresh ID/independent images/automatic serial and an empty client response.

- Current database/schema before this revision: Dexie 11 / RFI document schema 3. Append Dexie version **12** to migrate schema-3 pixel widths to normalized, bounded percentages; set current `DATABASE_SCHEMA_VERSION` accordingly. Keep previous v1→2 and v2→3 upgrades and all other stores unchanged.
- New backup contract is JSON schema **5**. Keep importing schema 1 (no RFI), schema 2 (RFI v1), schema 3 (RFI v2), and schema 4 (RFI v3 pixel widths and saved responses). Validate each original shape before conversion; migrate to RFI schema 4/backup schema 5. New exports use schema 5. Keep old image payload/ownership and 100 MiB checks.

## Implementation order

1. **Domain/migration:** bump RFI schema to 4. Convert schema-3 pixel widths into bounded percentages summing to 100; default old pasted tables to 100% width. Add validated `textSize` mark and table `displayWidth`. Keep v1/v2/v3 migration/validation helpers.
2. **Database/backups:** Dexie v12; JSON backup schema 5. Migrate v1–v4 backups and all old local docs; update project/workspace constructors and all import/export/duplicate/restore/delete lifecycle paths. Retain response/widths and image remapping.
3. **Table geometry:** full-width 100% table; use percentage colgroup; resize one shared boundary at a time within adjacent column bounds; keyboard support and reset. Remove horizontal scroll ancestor. Put row actions compactly inside Serial so there are exactly three actual columns. Freeze headers below the sticky app bar.
4. **Content height/response:** response textarea autosizes after input, initial mount and width change; no inner scrollbar for ordinary response content. Inquiry display/editor content flows naturally to determine row height.
5. **Text size/toolbar:** add strict Small/Medium/Large mark serialization and render in screen/print. Add slim one-row toolbar, horizontally scrollable on narrow inquiry widths.
6. **Excel table resizing:** add bounded displayWidth and NodeView corner/keyboard resize; persist on completion; include in read-only and print renderers. Ensure HTML/TSV Excel paste nodes use ProseMirror mark names (`textStyle`, `highlight`, `rfiTextSize`) before `nodeFromJSON`; convert to persisted mark names on save.
7. **Documentation/manuals:** update this plan, `SMART-RFI-EXECUTION-TASKS.md`, and `src/features/rfi/manualChecks.md`.

## Manual acceptance

User verifies with no automated commands: existing schema-3 DB/backups; default/edited/duplicated response; responsive 100% outer table; shared-boundary resizing and saved proportions; sticky header during page scroll; content-driven row/response height; all three text sizes; slim toolbar; Excel HTML and TSV paste including colored/bold cells; table corner resize/reload/PDF; preserved autocomplete; A4 PDF width and content. Also verify old annotations remain visible, all annotation controls are gone, no upload/Add Image button or image ordering controls remain, and Reports Remarks still behaves the same.
