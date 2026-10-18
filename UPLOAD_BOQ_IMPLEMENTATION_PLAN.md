# Upload BOQ — implementation plan (planning only)

## 1. Executive overview and scope

Add an **opt-in, project-specific** original-BOQ workflow inside Cost Load: select a `.xlsx` file and worksheet, manually map columns and range, preview/validate rows, commit only into an empty project, retain the exact original file offline, estimate COST using the existing engine, set a project Pricing Factor, inspect a read-only original, and preview/download a *new* priced copy. Existing populated projects and their COST/Report/Resources behavior must remain unchanged. No code or database changes are part of this document.

**Non-negotiable architectural finding:** the application presently treats a BOQ item as a *sheet + normalized BOQ code* group, not a first-class record. Duplicate source codes therefore cannot safely use the current summary, description, remark, or cost grouping unchanged. Implementation must add stable imported-item identity through the affected paths; do not merely attach Excel row numbers to displayed report rows or silently combine duplicates. The existing "Import Excel" control **replaces** the active sheet and is NOT this feature.

## 2. Existing architecture and reusable pieces (verified in source)

| Area | Actual code / behavior | Reuse and gap |
|---|---|---|
| Routing/creation | `src/pages/NewProjectPage.jsx` calls `createProjectWithFirstSheet`; `src/database/repositories.js` creates `Sheet 1` with zero rows using `createSheetRecord`/`createBlankWorksheet` (`src/domain/normalization.js`). `src/pages/ProjectsPage.jsx` supports duplicate, delete, JSON backup/import. | Empty project already exists without a new creation flow. |
| Cost Load | `src/pages/CostLoadPage.jsx` contains `.cost-toolbar`, `SheetTabs`, `CostGrid`, `ExcelExchangeControls`, summary footer, `RemarkEditor`. Styles in `src/styles/index.css`; common `tool-button`, `toolbar-group`, `toolbar-divider`, `Modal`/`ConfirmDialog` in `src/components/Modal.jsx`, toast `notify` in `src/stores/uiStore.js`. | Add one compact grouped set of four controls; use existing modal styling. No separate page. |
| Item/data model | `src/domain/types.js`, `normalization.js` (`createBlankRow`, `createId`), `validation.js` (`validateRow`, `validateWorksheet`, `validateProject`), `constants.js` (`ROW_LIMIT=10000`, `EXCEL_IMPORT_LIMIT=25 MiB`, text/number limits). `CostRow`: `id`, `boqCode`, `resource`, `cqbi`, `unit`, `cr`, `rate`, `override`, `boqQty`, `remark`; worksheet has `reportDescriptions`/`reportRemarks` maps. There is **no BOQ description or stable item ID** on normal rows. | Create a blank resource row per imported item; quantity goes to `boqQty`, unit to `unit`; description/remark into report-level fields. Do **not** put client's Rate into resource `rate` or Total into `override`/COST (they mean different things). Preserve those values in original workbook only. |
| Calculations | `src/domain/calculations.js`: `getCost=cqbi*cr*rate`, `getUsedCost=override ?? getCost`, `getTotalCost=usedCost*boqQty`, null means missing and zero is valid. `src/domain/boqItemCostSummary.js` aggregates by normalized code and divides total by max quantity; `src/domain/reportRows.js` builds Report summary. `src/features/cost-grid/boqUnitCostPerCqbi.js` is display-only, **not** selling price. | Selling math is a separate export-only projection. For imported items, aggregate existing `getRowDerivedValues`/`getUsedCost` by stable item ID, not `summarizeBoqItemCosts` by code. Explicitly handle zero quantity and incomplete resource rows. |
| Report | `src/pages/ReportsPage.jsx`, `src/domain/projectSummary.js` and `reportRows.js` group assigned rows by normalized code; unassigned items live in `project.unassignedItems`. `reportTableEdit.js` moves rows between sheets and maintains report maps; `reportItemPaste.js` currently rejects duplicate code per sheet. `reportDescriptions.js`/`reportRemarks.js` key text by code and reconcile on edits. `src/features/report-remarks/RemarkEditor.jsx` wraps `SmartWritingProvider`; Cost Load and Reports use it and `saveReportsRemarkWithLearning`. | Integrate by item identity for imported records, preserve legacy code-group semantics for others. Reuse the existing Reports Remark editor and learning flow; don't duplicate Smart Writing. Resource-row `remark` is distinct from Reports Remark. |
| Resources | `src/pages/ResourcesPage.jsx`, `src/domain/projectResources.js`, `workspaceStore.setResourceRate` update resource rows by resource/unit; `worksheetRates.js` manages rate edits. | Imported placeholder rows have no resource cost until estimated. Do not write client selling rates to resource rates. |
| Persistence | `src/database/database.js` Dexie database currently ends at `version(14)` (note `DATABASE_SCHEMA_VERSION=12` in `constants.js` is **not** current Dexie version). Tables: projects, sheets, settings, assemblies, attachment metadata/blobs, remark learning, RFI documents/images. `repositories.js` has transactions, `saveReportTableChanges`, `saveProjectMetadata`, backup/duplicate/delete functions. `src/stores/workspaceStore.js` uses Zustand, `mutateSheet`, `applyReportTableChanges`, dirty saves and `flushProject`/`guardNavigation`. `saveCoordinator.js` batches sheet saves. | Introduce one per-project workbook metadata record and one Blob record, separate from repeatedly saved project/sheets. Atomic import across all records, after flushing pending edits. Ensure every lifecycle/backup path includes new data. |
| Existing Excel | `package.json`: `xlsx@0.18.5`, `exceljs@^4.4.0`. `src/features/import-export/excelExchange.js`: SheetJS parses header-detected Cost Load template (chooses a worksheet automatically), ExcelJS **creates a new** formatted Cost Load workbook. `ExcelExchangeControls.jsx` replaces an active sheet; accepts `.xlsx,.xls,.xlsm`. `reportExcelExport.js` similarly creates new report workbooks. | Neither importer nor creator is suitable unchanged for manually mapped, loss-minimizing original-template export. Reuse lazy ExcelJS import, download Blob/URL cleanup patterns and numeric validation limits. Keep old exchange separate. |
| Performance | `CostGrid.jsx` uses `@tanstack/react-virtual` vertical virtualization and `@tanstack/react-table`; Report summary renders its rows in a normal HTML table (`ReportsPage.jsx`). `saveCoordinator` queues writes; large sheet history clones are bounded by `HISTORY_ENTRY_LIMIT`/`HISTORY_BYTE_LIMIT`. | Reuse virtualizer for read-only preview (not editable CostGrid); batch import, avoid 2,000 `mutateSheet` calls and React updates. Measure Report with 2k items. |
| Backups | `repositories.js` `exportProjectSnapshot`, `exportAllProjectsSnapshot`, `importProjectAsNew`, `replaceAllProjects`, `duplicateProject`, `deleteProject`, `deleteAllLocalData`; `validation.js` validates backup versions 1–7. | JSON backup currently knows nothing about original workbooks. Must extend version/serialization, remap IDs and clean up blobs; otherwise app backup/duplicate silently loses the feature. |

## 3. User workflow and Cost Load toolbar

1. User prepares original `.xlsx` in Excel: explicit code and numeric quantity cells, intended pricing destinations; saves cached formula results if used. New blank project → Cost Load → **Upload BOQ**.
2. Pick file (size/type validation); choose worksheet *explicitly*, choose first/last Excel row (inclusive; default first row 2, last used row), see a windowed sample. Map BOQ Code A, Description B, BOQ Quantity C, Unit D, Rate E, Total Amount F, Remark G; each selector may be changed; optional selectors may be `Unmapped`.
3. **Preview & Validate** summarizes examined/imported/skipped and reasons; confirm once. Sheet selection is never automatic; no header/code/description detection, text cleaning, AI or numeric-text coercion.
4. Import into project's blank `Sheet 1` (or chosen existing empty app sheet); cost estimate via existing grid/Resources, edit Reports description/remark via existing facilities; enter **Pricing Factor** (defaults 1.00).
5. **Preview Original BOQ** opens saved, read-only workbook tabs/grid. **Download Priced BOQ** first opens validation/results preview then downloads only on explicit confirmation.

Add a `toolbar-group` next to existing `ExcelExchangeControls` in `CostLoadPage.jsx` (do not rename legacy Export Excel/Import Excel). Buttons: Upload BOQ, Preview Original BOQ, Pricing Factor, Download Priced BOQ; tooltips and disabled reason text, keyboard/focus support. Preview/download disabled without saved original. Factor control can show 1.00 for every project but only persist/enable BOQ pricing when original is present; do not alter legacy cost workflows. Keep dialog state local or in focused new feature components; use `Modal`, `notify`, existing theme classes. Import operation busy state prevents double submits.

## 4. Eligibility, item identity, and data contract

**Eligibility:** query *all* project sheets, not active/visible sheet, plus `project.unassignedItems`; a project with any coded BOQ row/item is not empty. To prevent overwriting any user work, also refuse import when *any* sheet has a populated row (`isPopulatedProjectRow` in `projectSummary.js`), nonempty report-level maps, or any unassigned item; blank placeholder rows may only be accepted if demonstrably pristine, otherwise refuse. This conservative rule is stronger than merely "no BOQ items" and protects uncoded resource work. Refuse if a workbook record already exists, even after imported rows are deleted. At commit, recheck against persisted project/sheets and workbook record **inside the same Dexie write transaction**; after `guardNavigation`/`flushProject`, verify active project and target sheet again. No merging/replacement. UI disabled explanation: “Upload BOQ is available only for an empty project, and only once.” The legacy Excel replacement action must be blocked for a workbook-linked project (UI **and** its confirmation/write path); likewise any whole-sheet destructive import path must not silently detach provenance. Existing projects without a workbook retain legacy Excel behavior.

**Recommended imported-item model (scoped opt-in):** add optional immutable `sourceItemId` on rows of imported items and unassigned item records; one unique ID *per imported Excel row*, independent of BOQ code and resource-row `id`. Store reference records keyed by `sourceItemId` in workbook metadata: `{sourceItemId, workbookId, worksheetName, worksheetIndex, excelRow, originalCode, originalCodeCellText, importBoqQty}` plus selected mapping (one mapping for selected sheet). Row IDs remain stable for normal edits/moves; new resource rows belonging to that item inherit `sourceItemId`, while copied/duplicated BOQ items must receive a new, **unlinked** identity. Validate uniqueness of `(workbookId, worksheetIndex, excelRow)`, row-to-item membership, and reject ambiguous splitting/merging of imported identities; never reuse an imported `sourceItemId`. Ref metadata survives deletion as an orphan so the original row remains untouched and the summary can explain it.

**Mandatory compatibility work:** `validateRow` and `validateProject` currently reject unknown row/unassigned fields; `types.js`, `reportTableEdit.js`, grid row insert/copy/delete/rename paths, `workspaceStore` reconciliation, `reportRows.js`, `projectSummary.js`, `reportDescriptions.js`, `reportRemarks.js`, backup and duplication must explicitly support identity. Introduce item-key helper: imported `sourceItemId` when present, otherwise existing sheet+normalized code semantics. For imported items with duplicate codes, Reports must render distinct rows and store description/remark keyed by item identity (e.g. separate `reportItemText` map keyed by ID for imported items, retaining legacy maps for legacy groups); grid operations that implicitly edit *all* same-code rows (e.g. `CostGrid.jsx` CC/VV/PP replacement, image/assembly groups) must either become item-aware or be disabled with a clear notice when duplicate imported codes make the target ambiguous. Report move, rename, undo/redo and unassigned transitions must preserve identity and item text; `reportTableEdit.js`'s same-code destination collision and `reportItemPaste.js`'s duplicate prohibition require targeted imported-ID behavior (never globally relax legacy rules). A duplicated sheet/project must not copy a source reference pointing to the same Excel row without remapping ownership; recommend copied sheet rows become unlinked; duplicated **project** may clone workbook and remap all source IDs and refs atomically. Test attachment association too. If this work cannot be safely completed in initial implementation, **block duplicate-code imports with an explicit reason** rather than claim duplicate support or price ambiguous items; this is a scope fallback requiring user approval because it changes the stated import rule.

Original code should remain the exact human-readable Excel identifier in source metadata. Existing `normalizeBoqCode` uppercases/trims Cost Load codes; for imported display/cost identity retain a deliberate source text representation (including leading zeroes), with ID used for linking. Do not silently convert number 00123 to 123: prefer text or Excel formatted-display code when verified; if formatting/precision is ambiguous, show a blocking pre-import error with Excel coordinate and request user preparation. Display/report code behavior must be evaluated against the legacy normalization rules before shipping.

## 5. Manual mapping and row validation

Use a **new** `.xlsx` parser for this workflow, not `parseCostLoadExcel` (which auto-detects headers/sheets and coerces text). Start with existing `exceljs` for `.xlsx` read and template write, subject to preservation qualification below. Load `file.arrayBuffer()` once before DB transaction; retain original `Blob` bytes and filename separately. Workbook selection lists worksheets in workbook order; reject zero sheets. Show sheet-used range and visible sample with Excel row numbers/column letters. Range: explicit first and last 1-based row, with default first 2, configurable to 1 for no headers. Validate mapping columns exist (`A`, `AA`, etc.), mandatory Code and Qty present, mapped columns distinct to prevent accidental overwrites, destination Rate/Amount/Remark never collide with Code/Qty or each other; warn if mapped export cells are merged/formulas/protected rather than writing unsafely. No attempt to infer appropriate sheet/headers/data.

For every Excel row in the inclusive selected range (including empty rows): read exactly mapped cells; import **iff** code is nonempty AND quantity is a finite numeric cell, or a formula cell with finite cached **numeric** result. Accept zero, negative numeric if within current `NUMERIC_ABSOLUTE_LIMIT` (decide whether negative BOQ quantities are supported by client; existing row validator allows them), and decimals at full JS double precision within existing limits. Reject blank, text (including numeric-looking text), boolean, date, Excel error, and formula without numeric cached result. No evaluating formula expressions, parsing display text, rounding quantity, or implicit `parseNumeric` for Excel cells. Code read as literal text/display-identifiable code; do not use raw JS `String(number)` if Excel format supplied leading zeros. Optional Description/Unit/Remark: empty/unmapped → `''`; nonempty unsupported Excel value, over-limit text or unsupported formula result → show row-specific validation failure rather than automatic interpretation. Original client Rate/Amount are optional *destinations* only: leave resource `rate`/`override` null, never import as COST. Keep original Excel untouched.

Classify each row once with deterministic reasons: missing code, invalid/missing numeric quantity (both if applicable); per-row report, aggregate reason counts and totals (`examined=imported+skipped`). For otherwise eligible rows that violate schema limits, source-code ambiguity, duplicate identity, or unsafe mapping, block commit and report coordinates; do not silently skip eligible rows (preserves iff rule). If zero rows imported, do not commit a workbook. Prevalidate target sheet row limit, text lengths, IDs, project validation and output cell conflicts; offer a small sample plus downloadable/copyable error list if long. Use cached formula result only; a formula's number format/display must not change numeric quantity.

## 6. IndexedDB, transaction boundaries, and lifecycle

Proposed Dexie v15 (`database.js`): `boqWorkbooks: 'projectId, workbookId'` (one small metadata record per project with `workbookId`, filename, mime, sheet names/order, selected sheet name+index, range, column map, reference array, createdAt, optionally file hash); `boqWorkbookBlobs: 'workbookId, projectId'` (one Blob containing **unaltered** original file). `ProjectRecord.pricingFactor` optional, default to 1 in read/derived behavior for pre-feature projects; validate finite `0 < factor <= 1`. Avoid a second full workbook copy in Zustand or sheet history. Consider a dedicated refs table/index only after measuring 2k records; metadata array is sufficient for one original per project. Independently verify Blob retrieval after restart. On deletion, remove metadata+Blob in same transaction as project; implement orphan cleanup only for verified orphan records, never on mere row deletion.

`commitOriginalBoqImport` proposed in `repositories.js` or a small `src/features/upload-boq/boqRepository.js`: pre-parse and prepare candidate worksheet outside transaction; flush saves and navigation guards; in a **short, synchronous-IndexedDB-only** `rw` transaction over projects/sheets/boqWorkbooks/boqWorkbookBlobs re-read project/sheets, enforce empty+no-existing-workbook and expected target ID/version, validate final project, `bulkPut` target sheet and `add` metadata+Blob, update project timestamp/factor default. Dexie transaction abort rolls back everything on quota/error/race. Do not await Excel parsing, file reads, workers or React actions inside transaction. Refresh Zustand via `load(projectId,true)` after success; clear stale sheet history, keep workbook Blob out of store; if reload fails after DB commit, show recoverable “import saved, reopen project” not “import failed”. Multi-tab concurrency: transaction recheck plus unique projectId key; document concurrent unsaved edits and block/stale-revision handling.

Factor writes through validated `saveProjectMetadata`-style project write; read latest in export after `guardNavigation`/`flushProject`, never use an unsaved input value. Existing `saveProjectMetadata` is not atomic read-modify-write and `saveReportTableChanges` rewrites project state; add a repository transaction that updates **only** pricingFactor on latest project, and ensure other project writes preserve it. `workspaceStore.syncProject` updates UI. Export reads workbook, metadata, project, sheets/unassigned in a consistent snapshot (after flush), then parses outside transaction; if project revisions change during preview→download, revalidate/rebuild and show changed-result notice. Database failures must not modify saved original or sheet rows.

**Backup contract is essential:** extend `src/domain/backupSerialization.js`, `validation.js` and `repositories.js` snapshot/import/replace flows with new version containing validated source metadata and base64 original bytes (using bounded/stream-conscious conversion patterned on `attachmentBackup.js`). Bump backup size limits/offer clear error for oversize. Legacy versions continue loading; new backups restore Blob and refs atomically, remap project/workbook/item IDs and sheet/row IDs. All-project restore clears workbook tables in the same transaction; duplication clones Blob once with new ownership/IDs (or, if not supported, explicitly prevent duplicating workbook-linked projects until supported—no silent loss). Delete/clear remove both tables. Tests with `fake-indexeddb` cover migration and backup roundtrip. `migrations.js` legacy workbook/worksheet handling should leave new fields optional; old projects get no BOQ workflow by default.

## 7. Original workbook preview

New read-only viewer in Cost Load modal (new component warranted, e.g. `src/features/upload-boq/OriginalBoqPreview.jsx`). Fetch saved Blob lazily on opening; parse one workbook/session; list all worksheet tabs in stored order, render row numbers and A/AA column labels, scroll both axes, modest zoom. Show cell display text and basic font/fill/alignment/border/column widths/row heights/merges where ExcelJS exposes them, escaping values through React. Render merged areas as one positioned owner cell where practical, no editor or save action. Use row virtualization (`@tanstack/react-virtual`); window columns or clip to viewport with sticky headers for wide sheets; bound sparse/full-sheet dimensions to actual occupied cells. Do not instantiate `CostGrid` (editable CostRow projection, wrong model). Cache parsed workbook only while viewer is open or bounded per-project/sheet; release buffers when closing/switching project. Formulas: display cached result if present or formula text clearly labeled (no recalculation); no promise to render charts, images, macros, conditional formatting or pixel-perfect layout. Preview must not mutate persistent bytes.

## 8. Selling-price projection and rounding

For imported **identity**: resolve all current resource rows with its `sourceItemId`, including unassigned rows. Compute unit COST from the existing engine, including `override` (via `getUsedCost`/`getRowDerivedValues`), never from client's original Rate. Require all relevant resource lines to have finite usedCost, a numeric quantity, and a coherent single BOQ quantity matching the imported item's intended quantity; mismatches are **conflicts**, not assumptions. For positive/nonzero quantity where all line quantities match, final unit cost is `sum(getUsedCost(row))` (equivalent to sum of derived line total / that quantity). For zero quantity, final unit cost is still `sum(getUsedCost(row))` **if all lines have zero qty**; exported total is 0. This avoids `summarizeBoqItemCosts`'s zero-denominator/null and `projectSummary`'s null-as-zero aggregation. If later edits change line quantities, offer explicit conflict until clarified, rather than borrowing `maxBoqQty`. A blank placeholder has `usedCost=null` → **unpriced**; explicit `override=0` or valid zero product → priced zero. Deleted/orphaned or multiple-location identity → conflict/unpriced; never price by code.

Validate factor on every save/export: finite number strictly `>0` and `<=1`; default `1.00`. `sellingUnit=finalUnitCost/factor`, `sellingTotal=sellingUnit*currentBoqQty`. Apply division **once**, and never write back to costs, Resources, Report or project summaries. `getRowDerivedValues` remains unchanged. App settings in `normalization.js` default `costDecimals=2`, `quantityDecimals=3`; `formatNumber` is display-only (default max 6), and Excel generators format money as two decimal places but may hold more precision. **Recommended export policy:** compute unit sale in full precision then round to 2 decimal currency units; compute total from **exported rounded unit × full-precision BOQ qty**, round total to 2 decimals using one documented decimal rounding rule. Both preview and written numeric cells use the same rounded values (`0.00` number format), while original quantity cells remain untouched. JS float tie behavior needs tests; if financial precision is contract-critical, evaluate a decimal arithmetic library before implementation (no dependency added by this plan). Flag overflow/nonfinite values as conflicts. If client needs 3+ currency decimals, make precision an explicit project export setting in a later approved scope rather than silently changing formulas.

## 9. Priced export, safety gates, and preservation

New focused pure planner (e.g. `src/features/upload-boq/boqPricing.js`) builds immutable rows of `{sourceItemId, original worksheet/index/row, original code, current code, cost state, factor, selling unit/total, remark, destinations, issues}`. Read current Reports Remark by imported identity via existing remark storage/adapted helper; **not** `CostRow.remark`. Empty current remark writes an empty string only when mapped and explicitly intended, not arbitrary cell deletion. Imported original Rate/Amount values are not treated as prices. Validate selected worksheet index+name, original Code/Qty cells against saved source fingerprint/text and cached numeric import quantity (allow a later app quantity edit but verify source hasn't changed), row bounds, uniqueness of target coordinates, unmapped fields, merged-child cells, formula/protection conflicts, and reference membership. Any uncertain item or occupied/conflicting target → skip *that item entirely* (no partial Rate/Amount write); show reason. Unpriced items leave **all** original cells, including remarks, unchanged. Skipped source rows untouched. A mapped but already-populated client Rate/Amount/Remark cell is an intended overwrite only with explicit preview warning; if it contains formula or is protected/merged in an unsafe way, block that item unless preservation can be proven. Source-specified optional unmapped fields are omitted, not guessed; for mapped destinations, write only Rate, Amount and current Remark. If neither price destination exists, explain no price will be written; never report it as successfully priced. Count imported, priced, unpriced, missing references, unmapped export fields and conflicts separately (overlapping categories clearly labeled), show a short row-level preview with original row and both selling values; require explicit Download.

Export: load saved original Blob with ExcelJS `workbook.xlsx.load(await blob.arrayBuffer())`, modify only validated cells in selected sheet (`getCell` using mapped letters and 1-based row). Preserve original style/numFmt if numeric-friendly; if General/invalid, set a minimal currency number format only on target cells, never style whole rows. Write numeric finite sale values, and text remark; do not reorder/add worksheets, overwrite description/quantity/source file, or recalc formulas as an app cost mechanism. Generate `writeBuffer()` → downloaded `*-Priced-BOQ.xlsx` Blob; revoke URL. Offer meaningful error if no eligible priced items/destinations. Reparse/validate from a fresh original for every export; no accumulation of prior exports.

**Preservation qualification gate (before shipping):** ExcelJS read/write reconstructs the ZIP, not byte-for-byte untouched workbook internals. Test fixture matrix: multiple sheets/order, widths/heights, styles, merged cells, shared strings, data validations, print settings, images/charts, conditional formatting, external links, defined names, formula caches, hidden sheets and VBA-free `.xlsx`; diff *non-target* OOXML parts/cells and open resulting files in Excel/LibreOffice. ExcelJS can lose unsupported extensions/features or cached formula results; `xlsx` 0.18.5 is useful for parsing but not a guarantee of style/layout preservation on rewrite. If acceptance requires faithful retention of unsupported parts, design a **targeted OOXML ZIP XML patcher** for only selected worksheet cells (ZIP dependency/architecture and XML/sharedStrings/style/formula handling require proof), otherwise block unsupported workbooks with clear guidance instead of silently corrupting them. No `.xls`/`.xlsm` support initially: ExcelJS XLSX writer would not preserve legacy format/macros; reconsider only with demonstrated round-trip tests. The immutable original always remains available for recovery.

## 10. Performance, accessibility, and reliability

Target 1,000–2,000 items; honor 25 MiB current import cap initially, benchmark compressed-size vs decompressed memory and reject ZIP bombs/oversized dimension ranges. Parse once for mapping, scan selected rows O(n), generate IDs once, batch a single sheet/metadata write; chunk progress rendering (and consider a Web Worker for parse/serialize if >~100 ms frames in target browsers—verify ExcelJS worker bundling under Vite/single-file build before committing). Don't put workbook in Zustand/undo snapshots; preview virtualize 2 axes when needed, bound React sample rows; export one parse and O(n) indexed lookup, keep UI busy and cancellable before commit, report quota errors. `CostGrid.jsx` already virtualizes; Reports does not, so test responsiveness and consider a scoped Report optimization if 2k groups lag (do not redesign Reports). Existing `index.css` themes, `Modal` focus trap, toasts/validation and button labels should be preserved. Avoid confusing COST and Selling Price anywhere: selling numbers appear only in BOQ export preview/output.

## 11. Edge-case test matrix and acceptance criteria

Implement pure parser/pricer tests, fake IndexedDB repository tests (as `src/database/*.test.js` does), Excel golden-fixture comparisons and manual browser tests after reopening the app:

| Scenarios | Expected behavior |
|---|---|
| Empty workbook / no sheet / no eligible rows; multiple sheets | Explain and never commit for empty; explicit worksheet choice; order/names preserved. |
| Blank/interleaved rows; missing code; missing/invalid qty | Examine every selected row, skip with counted reasons; skipped workbook rows unchanged. |
| Qty zero/decimal; cached formula result; formula missing cached result; numeric-looking text | Zero/decimal/cached numeric imported precisely; missing-result/text skipped, formula expression never imported. |
| Missing Description/Unit/Remark/Rate/Amount | Eligible row still imported; optional blank text; no invented export destination. |
| Duplicate code/description; leading-zero code | Separate stable imported items/report remarks/pricing by source ID; original code preserved; ambiguous numeric code blocked with guidance. |
| Reorder, move between sheets/unassigned, rename to internal code | Source identity follows item/resource rows; export writes original worksheet+row, not display order/code. |
| Deleted item, deleted sheet, duplicate sheet/project, undo/redo, legacy Excel replacement | Orphan ref remains with no price; unsafe copy is unlinked or correctly remapped; destructive replacement blocked for linked projects. |
| Unpriced vs valid zero; qty=0; mixed or changed quantities | Missing cost yields unpriced; explicit cost 0 yields Rate 0/Amount 0; quantity mismatch conflicts; zero qty with valid cost has valid unit sale and zero total. |
| Factor empty, zero, negative, >1, NaN; factor edit after estimating | Invalid save/export rejected; new valid factor immediately reprices preview from latest costs without mutating them. |
| Unmapped Rate/Amount/Remark; duplicate destinations; missing ref; merged/formula target | Show omissions/conflicts and skip unsafe writes; no wrong-row or partial item pricing. |
| 2k rows, 25 MiB, restart, quota/import/export failure | Scroll/parse/export remain responsive enough for daily use; saved original remains accessible after restart; transaction rollback on failure; prior original never changed. |
| Formatting, merged cells, formulas, multiple worksheets | Compare untouched contents and preservation fixtures; unsupported cases explicitly blocked or documented, never claim byte-perfect output. |
| Populated project, second upload, old project | Upload disabled and commit refuses race; no merge/replacement; old COST/Reports/Resources and existing Excel exchange unchanged. |

**Feature-level acceptance:** (a) importing the example rows CW-01/500, CW-02/200 with blank optional fields, AD-01/0 yields exactly three items and skips blank-code/invalid-qty rows; (b) after reload all three retain source refs and original bytes; (c) factor 0.65 on final unit COST 100, qty 500 yields full-precision pre-round unit ~153.846153..., exported 2-decimal unit **153.85** and total **76,925.00** under recommended policy, with the policy named in preview; (d) distinct duplicate-code items receive different prices on their own original rows; (e) untouched cells/worksheets and original Blob compare identical to baseline where applicable; (f) COST report/resource values unchanged after factor edit/export; (g) normal project backup/restore/duplication retain or explicitly refuse workbook-linked operations, never silently lose the workbook.

## 12. Incremental implementation roadmap

Each phase should land tests before proceeding; no current-phase source changes are authorized by this plan.

| Phase | Existing files to reuse/change; proposed new files only if needed | Dependencies, risks, acceptance gate |
|---|---|---|
| **1 — architecture & identity** | `types.js`, `validation.js`, `normalization.js`, `projectSummary.js`, `reportRows.js`, `boqItemCostSummary.js`, `reportDescriptions.js`, `reportRemarks.js`, `reportTableEdit.js`, `CostGrid.jsx`, `ReportsPage.jsx`; optional `src/domain/boqItemIdentity.js`. Add opt-in item ID/text support preserving legacy grouping. | **Blocks all later phases.** Review grid/report/assembly/attachment operations for ambiguous same-code actions. Duplicate codes render independently; legacy fixtures unchanged. |
| **2 — upload/manual mapping** | `CostLoadPage.jsx`, `Modal.jsx`, `index.css`, `constants.js`, existing ExcelJS patterns in `excelExchange.js`; new `src/features/upload-boq/UploadBoqDialog.jsx`, `boqWorkbookParse.js`. Select explicit sheet/range/mapping; sample and file limits. | Phase 1; validate ExcelJS cache/display/format behavior and bundle offline. No automatic header/sheet guesses; `.xlsx` only. |
| **3 — validate/import** | `createBlankRow`, `validateWorksheet`, `validateProject`, `reportRemarks.js`, `reportDescriptions.js`, `workspaceStore.js`, `repositories.js`; new pure `boqImportPlan.js`. Construct 1 row per valid item, IDs/summary; do not use `ExcelExchangeControls` replacement. | Phases 1–2; unit cases matrix, duplicate isolation, exact row numbers, qty=0, schema limits. |
| **4 — storage & lifecycle** | `database.js` Dexie v15, `repositories.js`, `workspaceStore.js`, `backupSerialization.js`, `attachmentBackup.js` for pattern, `validation.js`, `migrations.js`, `ProjectsPage.jsx` backup flow; optional `boqRepository.js`. Commit Blob+refs+sheet atomically, cover delete/restore/duplicate. | Phase 3; fake-indexeddb rollback/quota/restart/backup/race tests; protect legacy Excel replacement for linked projects. |
| **5 — original preview** | `CostLoadPage.jsx`, `Modal.jsx`, `@tanstack/react-virtual` usage in `CostGrid.jsx`; new `OriginalBoqPreview.jsx`. Read-only workbook tabs, axes, zoom, basic merges/styles. | Phase 4; benchmark 2k rows, assert no DB writes when viewing. |
| **6 — pricing factor** | `normalization.js`, `types.js`, `validation.js`, `repositories.js`, `workspaceStore.js`, `CostLoadPage.jsx`; new pure `boqPricing.js`. Persist per project; use existing `getUsedCost`. | Phase 1 and 4; 0/1 boundaries, zero cost, missing cost, changed factor, row qty conflicts, rounding tests. |
| **7 — priced export** | `CostLoadPage.jsx`, `excelExchange.js`/`reportExcelExport.js` for download conventions; new `boqPricedExport.js` and export preview component. Load original template, validate refs/targets, only write safe mapped outputs. | Phases 4–6; fixture qualification for Excel preservation **must pass before enabling download**; validate preview versus generated cells. |
| **8 — regression & release** | Existing `*.test.js` patterns, `vite.config.js`, `package.json` scripts (`node --test` for JS tests, `npm run lint`, `npm run build`), browser smoke tests. | Verify offline/restart, backup, missing ref, duplicates/moves, old projects, 2k performance, 25 MiB bound. Document preview/export unsupported Excel features. |

## 13. Risks, limitations, unresolved decisions (recommendations)

1. **Duplicate-code coupling is the largest change:** existing grouping, reconciliation, bulk copy, remarks, paste, assemblies and images are code-centric. Recommend stable identity with legacy fallback, tested end-to-end before import UI; never use fake unique codes as user-visible BOQ Code. If too large, stop and request explicit product decision rather than silently merging or skipping valid rows.
2. **Workbook fidelity:** ExcelJS round-trip can remove unsupported OOXML constructs; preservation must be measured with representative client files. Recommend `.xlsx` allowlist based on fixture tests; block unsupported features or implement validated ZIP-level cell patching. Original stored bytes remain exact regardless of priced-export limitations.
3. **BOQ code leading zeros:** recommend text-formatted user-prepared codes and verified displayed text for numeric format; block ambiguous numeric cells. Current `normalizeBoqCode` uppercases codes; choose whether imported display preserves case without changing legacy code matching. Never remove leading zeros.
4. **Quantity edits vs original Excel quantity:** recommend exported amount use **current item BOQ quantity**, leave original quantity cell untouched, show conflict when current differs from original and require user acknowledgement (otherwise rate×original visible quantity may not equal written total). Alternatively block export until reconciled; decide with owner before implementation.
5. **Export partial success:** recommend fail-closed per imported item and show item-level omissions/conflicts; allow download of safe subset only after explicit preview, with clear counts, not a silently fully-priced claim.
6. **Currency rounding:** recommend exported rounded rate × original/current agreed qty rounded to 2 decimals (described above); confirm contractual currency precision and tie-breaking with owner. Formula `100/0.65` pre-round does **not** produce `76,923.08` when the exported unit rate is 153.85; state this visibly.
7. **Already-filled pricing cells/formulas/locked worksheets:** recommend warn for ordinary existing values and block unsafe formula/protected/merged target cells unless round-trip preserves them; changing formula cells is not “preserve unrelated formulas.”
8. **Backup size and single-file/offline build:** extending JSON backup with a 25 MiB Excel file increases memory/JSON size; test export/restore and quota limits in packaged Vite single-file build (`vite.config.js`). Do not leave workbook out of backups without prominent warning/explicit approval.
9. **No row/resource pricing inference:** BOQ item is unpriced until finite used cost is actually supplied on all required resource lines. Optional original rate/amount are never COST. Neither Report sum's null-to-zero behavior nor CostGrid footer should be used to infer pricing completion.

---

## 14. Execution handoff for the next coding agent — read this before changing code

This section converts the roadmap into an implementation contract. **Sections 14–19 take precedence over optional alternatives in sections 1–13.** Do not implement during planning; once explicitly approved, follow tasks in order. Do not skip a gate to make a later phase appear complete. If a preservation test, identity invariant, or user-requested behavior cannot be made safe, stop and report the exact blocker instead of guessing, silently weakening validation, or writing uncertain prices.

### 14.1 Scope and clean-code rules

* Only add behavior required for workbook-backed projects; when `sourceItemId`/workbook metadata is absent, retain existing code-group behavior. No recalculation of existing COST, no global normalization changes, no unrelated page redesign, no automatic detection. Put pure conversion/validation/pricing in `src/domain/` or focused `src/features/upload-boq/` modules, persistence in `src/database/`, presentation in small feature components. React components should orchestrate, not contain BOQ parsing or Excel write rules.
* Keep **one canonical item reference** (`sourceItemId`) on each imported resource row and one source-reference record in workbook metadata; keep imported description/Reports remark in one item-text owner (proposed `sheet.data.reportItemText[sourceItemId]` when assigned, or `unassignedItem.description/remark` when unassigned). Do not copy the original workbook into project metadata, Zustand or React state after the upload dialog closes. Do not use the original price columns as input cost.
* Use explicit names: `finalUnitCost`, `sellingUnitPrice`, `sellingTotalAmount`, `pricingFactor`, `excelRow`, `sourceItemId`; avoid generic `rate` in selling calculations. Use named pure helpers for repeated identity selection and guard logic. Keep functions short, validate at boundaries, no silent catch or fallback to zero, no `any`-style schema bypass, and no expensive `JSON.stringify` or deep clone in cell-render loops. Avoid touching legacy imports except to prevent unsafe replacement of a linked workbook.
* Add unit tests alongside pure modules and fake-IndexedDB repository tests before wiring UI; new tests must protect existing unlinked behavior. Use `node --test` for `.test.js`, `npm run lint`, `npm run build` after each integrated phase. These scripts exist in `package.json` (there is no dedicated `npm test` script). Do not install dependencies without a demonstrated need and user approval; assess installed ExcelJS first.

### 14.2 Decisions fixed for implementation (no guessing)

| Question | Implement this behavior |
|---|---|
| Target app sheet | Import into the **active** app sheet only when every project sheet and unassigned area is pristine; new project defaults to `Sheet 1`. Leave other empty sheets untouched. Blank pristine placeholder rows may be cleared in the same atomic import; any non-pristine row blocks import. |
| Source selection | `.xlsx` only, maximum 25 MiB compressed; no auto-pick sheet. First row defaults 2; last row defaults selected worksheet's observed last row. Both editable, 1-based and inclusive. Header rows outside chosen range untouched. Reject an invalid/empty range or a selected range larger than `ROW_LIMIT` for first release. |
| Mapping | Code A, Description B, Quantity C, Unit D, Rate E, Amount F, Remark G; Code/Quantity required; optional fields may be unmapped. Distinct nonempty column letters, case-insensitive input normalized to uppercase; no automatic matching. Rate/Amount/Remark mapping is also export destination. |
| Code cell | Accept nonempty text (preserve original exact display string in source record; app code uses existing `normalizeBoqCode` and retains leading zeroes). Accept numeric code only when ExcelJS can reliably produce an unambiguous displayed code with its number format; otherwise **block the import with coordinates** and tell user to format codes as Text and resave. Never convert numeric quantities or numeric-looking text as a side effect. |
| Eligible row with invalid optional text | Do **not** skip an otherwise eligible row: show a **blocking validation error for the whole import** (unsupported cached text type or text exceeds current field limit) so the user can fix preparation/mapping. The iff code+numeric-quantity condition determines inclusion, not whether the whole batch is valid. |
| Repeated codes | Imported items are distinct by `sourceItemId` even in the same app sheet; separate Reports row/description/remark and distinct resource rows; duplicate descriptions are allowed. Legacy items keep old code grouping. Do not substitute hidden suffix codes or block valid duplicates. |
| Extra app resource rows | Inserting directly above/below an imported row inherits its source ID **only** when it is intentionally part of that item. Appending a new blank row has no source ID. Pasted/duplicated content does not manufacture a source reference; cross-item paste edits values only. CC/VV/PP/assemblies must preserve destination source IDs; when code-based targeting matches multiple IDs, disable operation with clear error until an identity-aware target is implemented. |
| BOQ quantity edits | A price is exportable only while all resource-row BOQ quantities agree and equal the original imported quantity. If user changes qty, flag an item conflict; do not rewrite the original quantity cell or export an inconsistent amount. Updating quantity in Cost Load/Reports remains possible for COST as before. |
| Zero quantity | A valid priced item can have quantity 0, provided every line has numeric `boqQty=0` and finite `getUsedCost`; unit sale can be nonzero but total sale must be 0. Missing cost is not zero. |
| Price precision | Two decimal places for **both** exported numeric unit price and amount: `unit = roundTo2(finalUnitCost/factor)`, `amount = roundTo2(unit*originalQty)`. Use a deterministic decimal-safe rounding helper with tests around midpoint, negative, zero, overflow; no raw `toFixed`/binary float surprise. Preview shows exactly workbook values and explicitly notes totals are calculated from rounded rates. No new configurable precision in this release. |
| Destination conflict | If *any* mapped destination for an item is merged child, formula, protected/locked sheet cell, duplicate target address, or otherwise unsafe, mark the **whole item** conflicting; do not write its remark or price. Existing literal client Rate/Amount/Remark values may be overwritten only after they are called out explicitly in export preview. Unmapped fields are reported and not written. |
| No mapped price destination | Show warning/omission; item cannot count as successfully written, even if a remark is mapped. No remark-only update for an unpriced/unexportable item. |
| Partial download | Safe items may be downloaded when other items are missing/unpriced/conflicting, **only** after preview lists counts and affected row references and user explicitly confirms partial result. If no safe priced items, disable download. |
| Sheet duplication | In first release, reject `duplicateSheet` for a worksheet containing linked imported rows, in repository **and** show the reason in sheet UI. Do not accidentally duplicate refs. Duplicating an entire workbook-backed **project** must clone its workbook and remap every source ID; do not ship project duplication with detached references. |
| Formatting support | Original bytes stay exact; exported bytes are not guaranteed byte-identical. Qualify ExcelJS on client-like fixtures before claiming preservation; block files containing unsupported risky workbook features if round-trip is not safe. Do not automatically switch to a hypothetical XML patcher mid-implementation. Document specific proven limitations. |

### 14.3 Concrete data shapes and invariants

Use optional fields so old records remain readable; change validators *intentionally*, not by accepting arbitrary keys. Proposed persisted shapes (field names are the implementation contract):

```js
// src/domain/types.js, src/domain/validation.js
// CostRow may additionally contain: sourceItemId?: string
// WorksheetData may additionally contain:
// reportItemText?: { [sourceItemId]: { description: string, remark: string } }
// UnassignedReportItem may additionally contain: sourceItemId?: string
// ProjectRecord may additionally contain: pricingFactor?: number // effective default 1

// boqWorkbooks, PRIMARY KEY projectId (one original per project)
{
  projectId, workbookId, fileName, mimeType,
  sheetNames: ['original order', '...'], selectedSheetName, selectedSheetIndex, // zero-based index
  firstRow, lastRow, // one-based inclusive
  columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' }, // optional values null
  importedAt,
  references: [{ sourceItemId, workbookId, worksheetName, worksheetIndex,
    excelRow, originalCode, originalCodeCellText, importBoqQty }],
}
// boqWorkbookBlobs, PRIMARY KEY workbookId
{ workbookId, projectId, blob } // blob is untouched upload bytes, not a parsed workbook
```

`sheet.data.reportItemText` exists only for assigned imported items with nonempty text (or keyed empty values if needed to disambiguate edits). When moving to unassigned, transfer its description/remark into `UnassignedReportItem` and delete assigned map entry atomically; reverse when assigned. Its resource rows retain `sourceItemId` on every move. For unlinked items, continue using `reportDescriptions[normalizedCode]` and `reportRemarks[normalizedCode]`; never maintain both representations for the same imported item. A rename of an imported code changes display/app code, not `sourceItemId` nor `originalCode`. A source ID must never be attached to rows from multiple logical items; if corrupt, flag conflict, never coalesce. `validateWorksheet` should validate added `reportItemText` shape, limits and IDs. `validateProject` validates optional factor and imported unassigned ownership; cross-sheet uniqueness/association is validated by import repository and export planner using the references list.

**Identity helper contract:** `itemKey(row) = row.sourceItemId ? 'import:'+sourceItemId : 'legacy:'+sheetId+':'+normalizeBoqCode(row.boqCode)`. Keep sheet ID in the key for legacy. Define a separate helper for an unassigned item's `id` when unlinked. Build a map of source ID → `{sheetId or unassignedId, rows[]}` in O(total rows). Never use array index, sorted order, normalized code or description to find original Excel cells. Report summary `id` for imported rows should be stable (`import:${sourceItemId}`) across sheet moves; legacy ids stay as currently constructed. Unit Cost/Report COST projection for imported groups must use the same resource rows rather than the old by-code summary; do not alter legacy `summarizeBoqItemCosts` return contract for old tests. Aggregated report totals must avoid double-counting duplicate codes.

### 14.4 Exact phases, ordered tasks, gates and ownership

**Gate 0 — baseline and fixtures (no feature behavior).** Run `git status --short`, `node --test` on existing JS test suite, `npm run lint`, `npm run build`; record preexisting failures, do not fix unrelated ones. Build test workbooks in test code with ExcelJS: multi-sheet, blank row, duplicate code with differing description/remark, text `0012`, numeric qty 0/decimal, formulas with and without `result`, populated destination cells, merge and unrelated formula; keep fixtures small. Verify `.xlsx` formulas' cached `result` and number format are actually returned by installed ExcelJS. **Gate:** test helper produces deterministic coordinates and source bytes.

**Gate 1 — opt-in item identity before upload UI.** Add identity helper; extend `types.js`, `validation.js`, `projectSummary.js`, `reportRows.js`, `reportDescriptions.js`, `reportRemarks.js` to distinguish imported IDs and leave legacy semantics. Adapt `reportTableEdit.js` for identity-based source grouping, destination conflict checks, text moves, undo/redo compatibility, and unassigned transitions; adapt Report inline edits/paste and Cost Load `RemarkEditor` target (`CostLoadPage.jsx`, `ReportsPage.jsx`) to resolve imported note by source ID. Existing `saveReportsRemarkWithLearning` accepts sheet+code today; update validation and learning target safely for imported identity, retaining old API behavior for legacy. Ensure `reportExcelExport.js` outputs separate imported summary rows. Inspect `gridViewModel.js`, `projection.js`, `CostGrid.jsx`, `resourceCopy.js`, `assemblies.js`, `AssemblyDialog.jsx`, `imageAttachments.js`, `imageAttachmentTransitions.js` and `repositories.js` attachment helpers: code-based bulk actions on duplicate imported codes must be identity-aware or fail with message; normal row edits/new resource rows must not drop or leak source ID. **Gate:** two identical codes on one sheet render as two editable Reports items with separate text/cost and no ambiguous destructive action; all existing Report/grid/assembly tests still pass.

**Gate 2 — parse and manually plan.** Add `src/features/upload-boq/boqWorkbookParse.js` (format validation, worksheet metadata and mapping extraction) and `boqImportPlan.js` (pure row eligibility, reason counts, candidate resource rows and refs), tests. Use ExcelJS from `package.json`; never call `parseCostLoadExcel` from this workflow. Validate actual cell type and cached numeric formula result; retain Excel row numbers. Pass current optional field lengths from `constants.js`; construct one `createBlankRow()` per eligible item, set `boqCode`, `boqQty`, `unit`, `sourceItemId`, keep `resource=''`, `rate=null`, `override=null`, and write imported description/remark to `reportItemText`; original client selling values stay in the saved workbook. Duplicates create separate IDs. UI `UploadBoqDialog.jsx` uses explicit step state file → worksheet/range → mapping → preview; resetting sheet/range/mapping invalidates stale candidate; changing file revokes old parsed state. **Gate:** selected-row equation holds; two mandatory fields only; import is all-or-nothing for eligible rows with other validation errors; no automatic mapping.

**Gate 3 — atomic storage/eligibility.** Add `database.version(15).stores({...previous stores, boqWorkbooks:'projectId, workbookId', boqWorkbookBlobs:'workbookId, projectId'})` in `database.js` (copy existing v14 declaration without dropping tables). New `src/database/boqRepository.js` can house `loadBoqWorkbookMetadata`, `loadBoqWorkbookBlob`, `commitOriginalBoqImport`, `savePricingFactor`, `loadBoqExportSnapshot`; keep Dexie access out of UI. `commitOriginalBoqImport` gets prepared candidate+Blob, re-reads all persisted sheets/project and checks pristine/no-existing-workbook in one transaction, validates target, writes one sheet and both workbook records atomically, returns committed metadata. Flush/store/navigation first using `workspaceStore.guardNavigation`, then reload with `workspaceStore.load(id,true)`; a stale project or changed target must fail without writes. No `await file.arrayBuffer()` *inside* transaction. Repository must also protect replacement via legacy `ExcelExchangeControls.jsx` at confirmation, not merely hide button. Guard duplicate submission/multi-tab race with unique key and DB recheck. **Gate:** failing/quota/competing import leaves all records unchanged; after reload original Blob bytes and refs are identical; second upload refused even if all imported rows were deleted.

**Gate 4 — lifecycle/backup parity.** In `repositories.js`, extend `duplicateProject`, `deleteProject`, `deleteAllLocalData`, `exportProjectSnapshot`, `exportAllProjectsSnapshot`, `importProjectAsNew`, `replaceAllProjects`. `duplicateSheet` must reject linked rows before writing; wire explanation in `SheetTabs.jsx`. Project clone: create new project/workbook IDs; `cloneWithNewRowIds` already regenerates row IDs, so also remap old→new source IDs consistently across copied sheets, unassigned rows, `reportItemText`, reference list; clone original Blob once. Backups: update `ProjectsPage.jsx` and `SettingsPage.jsx` **both** from backup schema 7 to 8; `migrations.js` (`migrateBackup`) must accept v8 and continue handling v1–v7. `validation.js` backup validators must accept v8 and strictly validate workbook metadata/base64 only for v8; old backups still work. `backupSerialization.js` enforces `JSON_BACKUP_LIMIT=100 MiB`; 25 MiB binary→base64 may exceed if multiple workbooks in all-project backup: reject clearly rather than silently drop. Pattern for blob conversion: `attachmentBackup.js`. Restore/replace does full validation and decoding before transaction, then includes new stores in same transaction; if restoring a legacy backup, old local workbook records must be cleared along with old projects. Existing `ProjectsPage.jsx` and `SettingsPage.jsx` each explicitly set `schemaVersion:7`; do not forget either. **Gate:** export/import/duplicate/delete/full restore tests prove intact original bytes, correct owner IDs and prices; legacy backup fixtures still pass.

**Gate 5 — original preview and toolbar.** `CostLoadPage.jsx` uses `Modal`, status/tooltip styles in `index.css`, new `OriginalBoqPreview.jsx`, and metadata loader (not Blob in workspace state). Wire 4 controls with independent busy/error states; `Upload BOQ` disabled for populated/linked projects and at repository layer; view is read-only. Add row/column virtualization and zoom without affecting persisted file; test sheet switching, merge/basic formatting, malformed file and 2k-row scroll. **Gate:** preview only issues read queries, renders other tabs and numbers/letters, survives reopen and never modifies Blob.

**Gate 6 — pricing factor and planner.** Add validated optional `ProjectRecord.pricingFactor` with derived default 1; add DB-only atomic field patch to avoid overwriting concurrent unassigned changes; expose compact editor in `CostLoadPage.jsx`. In `src/features/upload-boq/boqPricing.js`, purely index rows by source ID, validate one current location, each row's quantity equals `importBoqQty`, finite used cost, and factor; derive unit sale/amount using fixed rounding rule. `getCost`, `getUsedCost`, `getTotalCost` remain unchanged; use `getUsedCost` and explicitly reject null even if summary total equals 0. Take current Reports Remark from `reportItemText` or unassigned item; do not read row-level resource remark. **Gate:** example 100/0.65 and 500 exports 153.85 and 76925.00; valid `override=0` produces priced zero; missing override/cost stays unpriced; change factor recomputes without writing any resource/cost cells.

**Gate 7 — workbook safety and export.** Add `src/features/upload-boq/boqPricedExport.js` and an export-preview dialog. Repository provides consistent read snapshot after save flush; planner rechecks original refs/cells, destinations and file suitability. For every item safe to write, load a fresh original workbook, set only mapped rate/amount/remark at stored coordinates; write new Blob. Before invoking download, re-read latest factor/sheets/metadata/revision and compare with preview snapshot; if stale, refresh preview and require confirmation again. Explicitly enumerate overwriting existing literal values, unmapped columns and unsafe rows. Validate ExcelJS preservation with test fixtures and manual Excel/LibreOffice opening; if preservation gate fails for a file, block export for it with explanation, leaving original intact. **Gate:** zero wrong-row writes with duplicate/reordered/deleted/moved items; non-target cells/sheets preserved in supported fixtures; no partial item writes; preview matches generated numeric cells.

**Gate 8 — end-to-end and release.** Test a clean project, multiple projects, existing populated project, empty source, 0/decimal/formula quantities, optional field blanks, duplicate code+description, reload, move to another sheet/unassigned, internal code edit, zero/unpriced, factor edit, partial export, backup restore, failure recovery. Benchmark 2k items; optimize only measured hotspots. Run `node --test` against all relevant `.test.js`, `npm run lint`, `npm run build` plus offline browser smoke with packaged `viteSingleFile` build. Do not mark feature complete if any gate fails; record limitation or request a decision.

### 14.5 Detailed repository operation sequence (avoid partial commits)

```text
Upload (UI): choose file → read ArrayBuffer once → ExcelJS parse outside transaction
  → choose sheet/range/map → pure scan/preview → guardNavigation + flushProject
  → check active project and expected sheet ID → commitOriginalBoqImport transaction:
      read project and ALL project sheets, metadata by projectId
      reject linked/populated/stale state and absent target
      validate candidate sheet/project and refs against original selection
      add metadata, add original Blob, put target sheet, patch project timestamp/factor
    commit → refresh loaded project once → display success/summary

Download (UI): flush outstanding edits → consistent read snapshot with project,
  workbook metadata, original Blob, all sheets and unassignedItems
  → pure price/target plan → show report and selling values → user confirms
  → compare latest project/sheet versions/factor or reread snapshot
  → fresh parse of original Blob → safety check cells → patch eligible targets
  → serialize in memory → download a NEW Blob, never save priced bytes to DB
```

Import transaction needs no manual rollback or compensating deletion: let Dexie abort atomically. Do not call existing `mutateSheet` to commit import, because its scheduled save could interleave with workbook metadata writes and its undo stack could erase imported rows while preserving the original link. An import is a project-level milestone, not one undoable grid edit. If a post-commit UI refresh fails, distinguish committed data from aborted transaction; reopen project to recover. For export ensure snapshot is consistent **before** parsing; guard against newer edits between preview and download using timestamps plus explicit revision/content equality (timestamps alone can collide). Do not retain an export plan across project changes.

### 14.6 Precise tests to write (examples of test names)

* `boqWorkbookParse.test.js`: required mapping distinctness; A/AA labels; fixed row coordinates with gaps; quantity numeric/zero/decimal; formula `{formula, result: number}` accepted; formula missing result/text result rejected; numeric-looking string rejected; blank code skipped; `0012` kept; incorrect number format blocked; optional blanks accepted; chosen worksheet only.
* `boqImportPlan.test.js`: `examined=imported+skipped`; counts for both missing fields; one ID per accepted row including repeated codes; two identical descriptions do not merge; eligible oversized description blocks whole commit; `ROW_LIMIT` guard; no imported Excel Rate/Amount in CostRow rate/override.
* `boqItemIdentity.test.js` and adapted `reportRows.test.js`/`reportTableEdit.test.js`: old by-code groups unchanged, imported duplicates distinct, description/remark editing isolated, quantity edits retained, move/undo/redo retain source ID, unassigned move transfers text, rename does not change source reference, ambiguous CC/assembly/image action safely refused.
* `boqRepository.test.js` with `fake-indexeddb`: empty-only under transaction; concurrent second import; existing unassigned/uncoded resource blocks; quota-style exception rolls back all stores; original byte comparison after close/open; duplicate project remaps IDs; duplicate linked sheet refuses; deletion and all-project restore clean up records; old DB v14 upgrade and old v7 backup remain readable.
* `boqPricing.test.js`: complete resource lines including overrides, valid zero and missing cost distinction, zero quantity, different quantities conflict, deleted source, duplicate code independent outputs, factor bounds, midpoint rounding, overflow; read current **Reports** Remark only.
* `boqPricedExport.test.js`: map destinations E/F/G and nondefault AA/AB/AC; unmapped fields remain untouched; skipped source row remains untouched; source mismatch/merged child/formula/locked target results in conflict without partial item write; unrelated formula and sheet order preserved in qualified fixtures; exported bytes differ from but do not mutate stored original.
* UI smoke: disabled explanation, upload step reset on worksheet/range/mapping change, keyboard/focus `Modal`, source preview tabs and zoom, export preview counts and explicit partial confirmation, stale preview protection, original file available after restart, old project legacy controls still function.

### 14.7 Definition of done and stop conditions

The next coding agent should deliver: tests passing; all four Cost Load toolbar controls; one original saved per empty project; import summary with strict mandatory-only selection; stable duplicated-code identity through Cost Load/Reports/Resource operations; project factor stored offline and applied exactly once; read-only original preview; validated price preview and safe priced `.xlsx`; successful project and full-workspace backup/restore and duplication; no changed COST formulas or legacy behavior. Report touched files, test/build outcomes, Excel preservation fixtures/limitations, and any unsupported input restriction.

**Stop and request direction instead of improvising** if: stable identity cannot coexist with an existing code-based operation without data loss; ExcelJS destroys relevant client workbook elements and no proven safe exclusion is available; a requested currency/quantity rule conflicts with contract behavior; project backups cannot be made lossless under storage limits; an import/export test would write to an uncertain cell. In those cases, do not ship a partially working Download Priced BOQ button or silently downgrade the iff import rule.

## 15. Task ledger: exact phased checklist for implementation

**Instructions to executing agent:** Each checkbox is a separate deliverable or verification. Execute in numerical order. Check a line only after its outcome is verified; do not mark a planned edit as completed merely because code was written. Read the referenced source before modifying it. Keep a short phase completion note with tests and known limitations in the implementation handoff, not in a second planning document. Where a line says “block,” surface a useful message to the user and leave persisted records unchanged. Existing sections 1–14 define the business rules; this ledger provides the order and concrete work. Every phase ends in a gate; do not advance past a failed gate.

### Phase 0 — baseline, scope, and deterministic Excel fixtures

- [ ] P0.001 Confirm explicit approval to modify app source before starting implementation.
- [ ] P0.002 Run `git status --short`; record existing user changes and do not overwrite them.
- [ ] P0.003 Read `package.json` to confirm installed ExcelJS, SheetJS, Dexie, React and virtualizer versions.
- [ ] P0.004 Read `vite.config.js` to confirm offline single-file build requirements.
- [ ] P0.005 Read `src/database/database.js` and confirm the latest Dexie version is 14 before defining version 15.
- [ ] P0.006 Read `src/domain/constants.js`; distinguish its `DATABASE_SCHEMA_VERSION` value from Dexie version.
- [ ] P0.007 Read `src/pages/CostLoadPage.jsx` and locate the exact toolbar insertion point.
- [ ] P0.008 Read `src/features/import-export/ExcelExchangeControls.jsx` and note its existing replacement behavior.
- [ ] P0.009 Read `src/features/import-export/excelExchange.js`; do not reuse header-detection import for Upload BOQ.
- [ ] P0.010 Read `src/database/repositories.js` project creation, sheet-saving and backup code paths.
- [ ] P0.011 Read `src/stores/workspaceStore.js` load, flush, history and project synchronization paths.
- [ ] P0.012 Read `src/domain/validation.js` required and allowed persisted fields.
- [ ] P0.013 Read `src/domain/calculations.js`; write down null-versus-zero cost behavior in tests.
- [ ] P0.014 Read `src/domain/reportRows.js`; document current sheet+code item grouping.
- [ ] P0.015 Read `src/domain/reportTableEdit.js`; document move and unassigned-item transitions.
- [ ] P0.016 Read `src/domain/reportDescriptions.js` and `src/domain/reportRemarks.js` code-keyed maps.
- [ ] P0.017 Read `src/features/cost-grid/CostGrid.jsx` code-based resource-copy and insert actions.
- [ ] P0.018 Read `src/domain/assemblies.js` and `src/features/assemblies/AssemblyDialog.jsx` group selection.
- [ ] P0.019 Read image attachment ownership and transitions before changing any identity action.
- [ ] P0.020 Run the existing JS test suite using `node --test` with a Windows-compatible explicit file glob.
- [ ] P0.021 Run `npm run lint`; record only baseline failures.
- [ ] P0.022 Run `npm run build`; record only baseline failures.
- [ ] P0.023 Build a tiny `.xlsx` fixture with one worksheet and one ordinary numeric quantity.
- [ ] P0.024 Add a second worksheet with a distinguishable sheet name and position.
- [ ] P0.025 Add a header row and choose imported range starting at Excel row 2.
- [ ] P0.026 Include one empty row between valid BOQ rows in the fixture.
- [ ] P0.027 Include a row with quantity but missing BOQ Code.
- [ ] P0.028 Include a row with BOQ Code but empty quantity.
- [ ] P0.029 Include a row with numeric quantity zero.
- [ ] P0.030 Include a row with a decimal quantity carrying more than three decimals.
- [ ] P0.031 Include a quantity formula with a cached numeric `result`.
- [ ] P0.032 Include a quantity formula without a cached numeric result.
- [ ] P0.033 Include a numeric-looking string quantity that must be skipped.
- [ ] P0.034 Include duplicate BOQ Codes with different quantities and descriptions.
- [ ] P0.035 Include duplicate descriptions with different BOQ Codes.
- [ ] P0.036 Include a text BOQ Code `0012` and verify its Excel cell type.
- [ ] P0.037 Include a numeric BOQ Code displayed with a custom zero-padding number format.
- [ ] P0.038 Include a nondefault Rate/Amount/Remark mapping fixture, including `AA`.
- [ ] P0.039 Include a formatted row with distinct fill/font/alignment/border.
- [ ] P0.040 Include a merged range that intersects a potential export destination.
- [ ] P0.041 Include unrelated formulas outside the price columns.
- [ ] P0.042 Include a formula directly inside a mapped price destination.
- [ ] P0.043 Include an already-filled literal price destination for overwrite warning tests.
- [ ] P0.044 Include a workbook with an empty selected worksheet.
- [ ] P0.045 Include a test workbook whose selected sheet has a sparse, distant used range.
- [ ] P0.046 Verify ExcelJS returns original sheet order from the fixtures.
- [ ] P0.047 Verify ExcelJS exposes cached formula quantity `result` as a number.
- [ ] P0.048 Verify ExcelJS exposes missing cached result distinctly from zero.
- [ ] P0.049 Verify ExcelJS cell `.text`/format handling on zero-padded numeric codes.
- [ ] P0.050 Verify ExcelJS merge ownership and target-cell addresses.
- [ ] P0.051 Record unsupported fixture features, not assumed support, before writing exporter.
- [ ] P0.052 Keep fixture construction separate from production parser.
- [ ] P0.053 Avoid checking in large binary workbooks when fixtures can be generated in tests.
- [ ] P0.054 Capture baseline expected BOQ/COST totals for an old project.
- [ ] P0.055 Capture baseline existing Import Excel and Export Excel behavior on an old project.
- [ ] P0.056 Capture baseline Report/Resources behavior on an old project.
- [ ] P0.057 Document where browser restart/offline smoke tests will run.
- [ ] P0.058 Do not add a new dependency merely to make test fixtures easier.
- [ ] P0.059 Keep all test fixture filenames and generated IDs deterministic.
- [ ] P0.060 Confirm only the planned feature files will be changed in later phases.
- [ ] P0.GATE All baseline commands and fixture behavior are recorded; any preexisting failure is clearly distinguished from feature regressions.

### Phase 1 — stable imported-item identity and legacy compatibility

- [ ] P1.001 Add a pure identity module at `src/domain/boqItemIdentity.js`.
- [ ] P1.002 Implement an imported item key derived strictly from nonempty `sourceItemId`.
- [ ] P1.003 Implement legacy item keys using sheet ID plus normalized BOQ code.
- [ ] P1.004 Implement a separate unassigned legacy key using unassigned item ID.
- [ ] P1.005 Make identity helpers return explicit invalid-state errors for missing required context.
- [ ] P1.006 Keep `normalizeBoqCode` unchanged for legacy behavior.
- [ ] P1.007 Add optional `sourceItemId` to `CostRow` documentation in `src/domain/types.js`.
- [ ] P1.008 Add optional `sourceItemId` to `UnassignedReportItem` documentation.
- [ ] P1.009 Add optional `reportItemText` to `WorksheetData` documentation.
- [ ] P1.010 Extend `validateRow` allowed keys by `sourceItemId` only.
- [ ] P1.011 Require `sourceItemId` to be a nonempty bounded string when present.
- [ ] P1.012 Keep all ten current required `CostRow` fields required.
- [ ] P1.013 Keep persisted `cost`, `usedCost` and `totalCost` prohibited.
- [ ] P1.014 Extend `validateWorksheet` for optional `reportItemText` object shape.
- [ ] P1.015 Validate item-text keys as nonempty imported IDs.
- [ ] P1.016 Validate item-text values as description/remark strings within current limits.
- [ ] P1.017 Reject arbitrary extra fields in each item-text value.
- [ ] P1.018 Extend unassigned-item allowed keys by `sourceItemId` only.
- [ ] P1.019 Validate all unassigned resource rows share the unassigned item's source ID.
- [ ] P1.020 Preserve unlinked unassigned-item validation rules unchanged.
- [ ] P1.021 Add pure grouping of assigned imported resource rows by `sourceItemId`.
- [ ] P1.022 Keep grouping of assigned unlinked rows by normalized code per sheet.
- [ ] P1.023 Ensure identical imported codes on one sheet produce two groups.
- [ ] P1.024 Ensure imported and unlinked groups sharing a code never merge.
- [ ] P1.025 Ensure stable imported group IDs do not depend on row position.
- [ ] P1.026 Update `src/domain/projectSummary.js` totals to count each imported identity once.
- [ ] P1.027 Keep existing legacy project summary totals and missing-cost counting.
- [ ] P1.028 Update `src/domain/reportRows.js` to produce one row per imported identity.
- [ ] P1.029 Read imported description/remark from `reportItemText[sourceItemId]`.
- [ ] P1.030 Keep unlinked description/remark reads from existing code-keyed maps.
- [ ] P1.031 Show each imported item's own unit and quantity.
- [ ] P1.032 Derive imported Report cost using only that identity's resource rows.
- [ ] P1.033 Keep legacy `summarizeBoqItemCosts` API and tests unchanged.
- [ ] P1.034 Update Report summary row IDs so imported IDs survive sheet moves.
- [ ] P1.035 Keep existing Report row IDs for unlinked groups.
- [ ] P1.036 Teach description write helpers to target imported ID when provided.
- [ ] P1.037 Teach remark write helpers to target imported ID when provided.
- [ ] P1.038 Keep existing code-keyed description/remark helpers for legacy paths.
- [ ] P1.039 Do not duplicate imported item text in legacy maps.
- [ ] P1.040 Adapt `workspaceStore.mutateSheet` reconciliation to retain imported text by ID.
- [ ] P1.041 Adapt grouped sheet reconciliation to retain imported text by ID.
- [ ] P1.042 Delete orphaned item text on intentional imported-item deletion, not source refs.
- [ ] P1.043 Preserve imported item text on row reorder or code rename.
- [ ] P1.044 Update `reportTableEdit.js` source grouping to select imported rows by ID.
- [ ] P1.045 Keep unlinked `reportTableEdit.js` source grouping by code.
- [ ] P1.046 Update report destination checking to allow distinct imported IDs with same code.
- [ ] P1.047 Continue rejecting legacy code-group collisions as before.
- [ ] P1.048 Keep `sourceItemId` on every row in a move to another sheet.
- [ ] P1.049 Transfer imported item text to unassigned item's text fields on unassign.
- [ ] P1.050 Restore imported item text from unassigned item on assignment.
- [ ] P1.051 Keep `UnassignedReportItem.id` independent of `sourceItemId`.
- [ ] P1.052 Preserve identity in Report undo and redo snapshots.
- [ ] P1.053 Preserve identity on Report quantity/unit/code edits.
- [ ] P1.054 Resolve Report inline description edit by summary row identity.
- [ ] P1.055 Resolve Report inline remark edit by summary row identity.
- [ ] P1.056 Resolve Report clipboard editing by summary row identity.
- [ ] P1.057 Update Report smart-writing save targeting for imported identity.
- [ ] P1.058 Preserve legacy smart-writing learning and target validation.
- [ ] P1.059 Update Cost Load `RemarkEditor` target to include `sourceItemId`.
- [ ] P1.060 Prevent Cost Load remark editing one imported item from changing another duplicate-code item.
- [ ] P1.061 Update Report Excel summary output to include both duplicate-code imported rows.
- [ ] P1.062 Keep Report resource-detail export COST columns unchanged.
- [ ] P1.063 Inspect and gate `CostGrid.jsx` CC/VV/PP operations on ambiguous imported codes.
- [ ] P1.064 Preserve destination IDs when resource-copy replacement targets one imported item.
- [ ] P1.065 Do not copy source IDs into another BOQ item with copied resources.
- [ ] P1.066 Teach row insertion above/below an imported row to inherit the selected item's ID.
- [ ] P1.067 Keep unconditional append of new blank row unlinked.
- [ ] P1.068 Ensure paste into cells changes values but never invents identity.
- [ ] P1.069 Prevent one row's edited code from silently merging two imported identities.
- [ ] P1.070 Inspect CostGrid's display-only item cost grouping; separate duplicate imported summaries.
- [ ] P1.071 Inspect `gridViewModel.js` code-only grouping for visual correctness with duplicates.
- [ ] P1.072 Inspect `projection.js` sorting/filtering; identity must not depend on visual position.
- [ ] P1.073 Guard ambiguous code-based assembly save/apply actions in domain and dialog.
- [ ] P1.074 Guard ambiguous code-based image attachment ownership in repository and UI.
- [ ] P1.075 Keep unambiguous legacy assembly/image operations working.
- [ ] P1.076 Keep source refs intact when an imported resource row is deleted.
- [ ] P1.077 Make deletion of the last imported resource row leave a detectable orphan ref.
- [ ] P1.078 Add tests with two imported items sharing the same code on one sheet.
- [ ] P1.079 Add tests proving duplicate descriptions are independent.
- [ ] P1.080 Add tests for import-ID rename, reorder, move and unassignment.
- [ ] P1.081 Add tests for add-row, copy, delete, undo and redo identity behavior.
- [ ] P1.082 Add tests for ambiguous code-only actions refusing to mutate state.
- [ ] P1.083 Run legacy Report, CostGrid, Resources, assembly and image tests.
- [ ] P1.084 Run lint and build after identity integration.
- [ ] P1.GATE Duplicate imported items remain independently editable and export-addressable; legacy projects retain their former grouping and COST behavior.

### Phase 2 — explicit workbook selection, manual mapping, and import staging

- [ ] P2.001 Create focused `src/features/upload-boq/boqWorkbookParse.js`.
- [ ] P2.002 Define an explicit supported-extension check for `.xlsx` only.
- [ ] P2.003 Check file presence and 25 MiB bound before reading bytes.
- [ ] P2.004 Reject `.xls`, `.xlsm` and misleading extensions without converting them.
- [ ] P2.005 Catch malformed ZIP/ExcelJS parsing failures with a user-readable error.
- [ ] P2.006 Read file bytes once and retain an independent original Blob reference.
- [ ] P2.007 Parse ExcelJS workbook only outside IndexedDB write transactions.
- [ ] P2.008 Capture worksheet names in original workbook order.
- [ ] P2.009 Capture worksheet indexes as zero-based references.
- [ ] P2.010 Reject workbook with no worksheets.
- [ ] P2.011 Require explicit worksheet selection from the user.
- [ ] P2.012 Do not prefer a worksheet named `BOQ Template`.
- [ ] P2.013 Do not inspect headers to choose a worksheet.
- [ ] P2.014 Read displayed used-range bounds without materializing arbitrary huge empty rectangles.
- [ ] P2.015 Default first row to 2 but permit 1.
- [ ] P2.016 Default last row to observed last row of selected sheet.
- [ ] P2.017 Validate first row as a positive safe integer.
- [ ] P2.018 Validate last row as a positive safe integer not less than first.
- [ ] P2.019 Reject selected range over 10,000 examined rows in first release.
- [ ] P2.020 Distinguish examined row count from worksheet's nonempty row count.
- [ ] P2.021 Implement column-letter parser for A through Excel's maximum column.
- [ ] P2.022 Normalize accepted column letters to uppercase.
- [ ] P2.023 Represent unmapped optional columns as `null`, never guessed indexes.
- [ ] P2.024 Apply required Code A and Quantity C defaults.
- [ ] P2.025 Apply optional Description B, Unit D, Rate E, Amount F, Remark G defaults.
- [ ] P2.026 Require BOQ Code and BOQ Quantity mappings before preview.
- [ ] P2.027 Reject a duplicate mapping between any two mapped fields.
- [ ] P2.028 Reject nonexistent/out-of-bound Excel column letters.
- [ ] P2.029 Keep mapping state scoped to the current upload dialog, not app settings.
- [ ] P2.030 Recompute a staged plan after a mapping change.
- [ ] P2.031 Recompute a staged plan after worksheet change.
- [ ] P2.032 Recompute a staged plan after range change.
- [ ] P2.033 Clear stale plan/confirm state on file change.
- [ ] P2.034 Never modify the uploaded file bytes while staging.
- [ ] P2.035 Create `src/features/upload-boq/boqImportPlan.js` for pure row decisions.
- [ ] P2.036 Examine every 1-based row inside the chosen inclusive range.
- [ ] P2.037 Read BOQ Code only from the selected mapped cell.
- [ ] P2.038 Preserve exact original code display in source metadata.
- [ ] P2.039 Normalize app BOQ code using existing normalization without losing leading zeros.
- [ ] P2.040 Block ambiguous numeric code display with cell coordinate and preparation instruction.
- [ ] P2.041 Classify whitespace-only text code as empty after existing code normalization.
- [ ] P2.042 Accept quantity from a finite numeric Excel cell.
- [ ] P2.043 Accept formula quantity only when its cached result is a finite number.
- [ ] P2.044 Accept numeric zero explicitly; do not use truthiness for eligibility.
- [ ] P2.045 Preserve decimal quantity as the underlying JS numeric value.
- [ ] P2.046 Skip empty quantity, including formula without cached result.
- [ ] P2.047 Skip numeric-looking string quantity without coercion.
- [ ] P2.048 Skip boolean, date, Excel error and text quantity cells.
- [ ] P2.049 Enforce `NUMERIC_ABSOLUTE_LIMIT` for eligible numeric quantities.
- [ ] P2.050 Skip rows with missing BOQ Code regardless of other mapped values.
- [ ] P2.051 Count missing code and invalid quantity independently if both apply.
- [ ] P2.052 Ensure each examined row is counted as imported or skipped exactly once.
- [ ] P2.053 Read Description/Unit/Remark only when explicitly mapped.
- [ ] P2.054 Treat empty optional cells and unmapped optional fields as empty app text.
- [ ] P2.055 Block batch if eligible row has unsupported optional formula/object value.
- [ ] P2.056 Block batch if eligible optional text exceeds app field limit.
- [ ] P2.057 Do not infer Resource text from Description.
- [ ] P2.058 Do not import client's Rate into `CostRow.rate`.
- [ ] P2.059 Do not import client's Total Amount into any COST field.
- [ ] P2.060 Create one `sourceItemId` per eligible original row.
- [ ] P2.061 Create one unique CostRow ID per eligible original row.
- [ ] P2.062 Set initial CostRow `resource=''`, `cqbi=null`, `cr=null`, `rate=null`, `override=null`.
- [ ] P2.063 Set initial CostRow `boqQty` to the exact valid numeric cell result.
- [ ] P2.064 Set initial CostRow `unit` to mapped optional Unit or empty string.
- [ ] P2.065 Keep CostRow resource remark independent of the Reports Remark.
- [ ] P2.066 Store imported Description/Remark under its source ID in `reportItemText`.
- [ ] P2.067 Preserve selected worksheet name and index on every reference.
- [ ] P2.068 Preserve original Excel 1-based row number on every reference.
- [ ] P2.069 Preserve imported numeric quantity on every reference for later export checks.
- [ ] P2.070 Preserve original human-readable BOQ code even if app code later changes.
- [ ] P2.071 Validate unique source IDs and unique source worksheet/row coordinates.
- [ ] P2.072 Validate staged CostRows with `validateWorksheet` before commit.
- [ ] P2.073 Validate target row count against `ROW_LIMIT` before commit.
- [ ] P2.074 Refuse commit for zero eligible rows, showing the reason counts.
- [ ] P2.075 Display first 30 staged imported/skipped rows and their original coordinates.
- [ ] P2.076 Display examined/imported/skipped counts and reason totals.
- [ ] P2.077 Make skipped-row explanations accessible without per-row modal prompts.
- [ ] P2.078 Add parser tests for valid/invalid/missing formula cached results.
- [ ] P2.079 Add tests for zero, decimal and numeric-looking text quantity.
- [ ] P2.080 Add tests for missing mandatory fields and blank rows between items.
- [ ] P2.081 Add tests for duplicate code and duplicate descriptions.
- [ ] P2.082 Add tests for nondefault mapping and `AA`/later columns.
- [ ] P2.083 Add tests for optional blank/unmapped fields.
- [ ] P2.084 Add tests for invalid optional text blocking whole batch.
- [ ] P2.085 Add tests proving app resource Rate and Cost are initially missing.
- [ ] P2.086 Run parser tests, existing Excel import tests, lint and build.
- [ ] P2.GATE Upload staging is deterministic, entirely manual, and makes no database writes before explicit confirmation.

### Phase 3 — IndexedDB schema, atomic import, and permanent workbook ownership

- [ ] P3.001 Read the entire existing Dexie v14 store declaration before adding a version.
- [ ] P3.002 Define Dexie v15 without dropping any existing store.
- [ ] P3.003 Define `boqWorkbooks` primary key `projectId` and secondary key `workbookId`.
- [ ] P3.004 Define `boqWorkbookBlobs` primary key `workbookId` and secondary key `projectId`.
- [ ] P3.005 Do not make destructive `upgrade()` changes to old project/sheet records.
- [ ] P3.006 Add optional persisted `pricingFactor` to ProjectRecord documentation.
- [ ] P3.007 Validate optional factor only if present, finite and within `(0, 1]`.
- [ ] P3.008 Supply effective factor 1.00 for projects missing the new field.
- [ ] P3.009 Add a dedicated `src/database/boqRepository.js` for workbook operations.
- [ ] P3.010 Expose a metadata-only read for toolbar enablement.
- [ ] P3.011 Expose a Blob read only for preview/export/backup operations.
- [ ] P3.012 Expose a consistent snapshot read for export after pending saves flush.
- [ ] P3.013 Check project existence before returning workbook metadata.
- [ ] P3.014 Verify metadata workbook ID agrees with Blob workbook ID.
- [ ] P3.015 Verify Blob record owner project agrees with metadata owner project.
- [ ] P3.016 Reject corrupt metadata rather than trying to infer an Excel location.
- [ ] P3.017 Keep Blob bytes out of `workspaceStore.project` and `sheets`.
- [ ] P3.018 Keep workbook metadata outside sheet history and undo snapshots.
- [ ] P3.019 Define a pure `isProjectPristineForBoqImport` predicate.
- [ ] P3.020 Check all app sheets, not only the currently visible sheet.
- [ ] P3.021 Check `project.unassignedItems` is absent or empty.
- [ ] P3.022 Check each sheet has no coded BOQ rows.
- [ ] P3.023 Check each sheet has no other populated resource rows.
- [ ] P3.024 Check reportDescriptions/reportRemarks/reportItemText maps have no user text.
- [ ] P3.025 Permit only truly blank, safe-to-clear placeholder rows.
- [ ] P3.026 Reject project when any prior workbook metadata record exists.
- [ ] P3.027 Validate eligibility again after navigation and pending-save flush.
- [ ] P3.028 Validate eligibility again inside the import Dexie transaction.
- [ ] P3.029 Read all persisted project sheets within the transaction.
- [ ] P3.030 Ensure active expected target sheet still belongs to the project.
- [ ] P3.031 Ensure the sheet's stored version/data is unchanged since staging.
- [ ] P3.032 Ensure project persisted version/data is unchanged since staging where relevant.
- [ ] P3.033 Keep file reading and Excel parsing outside the write transaction.
- [ ] P3.034 Keep all transaction awaits limited to Dexie/IndexedDB operations.
- [ ] P3.035 Validate candidate sheet and final project before persisting either.
- [ ] P3.036 Validate reference count equals staged imported row count.
- [ ] P3.037 Validate every referenced source ID has exactly one initial app row.
- [ ] P3.038 Validate every source coordinate is inside selected sheet/range.
- [ ] P3.039 Store source workbook bytes in exactly one Blob record.
- [ ] P3.040 Store mappings, sheet names/order, filename and references in one metadata record.
- [ ] P3.041 Write candidate app sheet and workbook records atomically.
- [ ] P3.042 Patch project timestamp and factor default in that same transaction.
- [ ] P3.043 Never overwrite a metadata record with `put` on a second upload.
- [ ] P3.044 Surface duplicate upload as a user-facing “already uploaded” error.
- [ ] P3.045 Surface populated project as a user-facing “create an empty project” error.
- [ ] P3.046 Surface quota exhaustion without deleting existing project data.
- [ ] P3.047 Do not use `mutateSheet` to commit import.
- [ ] P3.048 Flush pending saves before transactional import.
- [ ] P3.049 Call workspace navigation guard before import commit.
- [ ] P3.050 Reject import if the active project changes during dialog activity.
- [ ] P3.051 Reload workspace exactly once after successful transaction.
- [ ] P3.052 Reset stale per-sheet history after the import milestone.
- [ ] P3.053 Distinguish a committed import from a failed UI refresh.
- [ ] P3.054 Show “saved; reopen project” if commit succeeded but reload failed.
- [ ] P3.055 Disable second file selection for same linked project after success.
- [ ] P3.056 Make `ExcelExchangeControls.jsx` refuse Replace for linked projects.
- [ ] P3.057 Put legacy Replace refusal at its confirmation/save boundary too.
- [ ] P3.058 Keep unlinked projects' legacy Excel Replace behavior unchanged.
- [ ] P3.059 Guard any other whole-sheet replacement discovered during review.
- [ ] P3.060 Add fake-IndexedDB migration test from a v14 database.
- [ ] P3.061 Add atomic import success test covering sheet/metadata/Blob/project.
- [ ] P3.062 Add rollback test for thrown exception after writing metadata.
- [ ] P3.063 Add rollback test for a failure when storing the Blob.
- [ ] P3.064 Add race test with two competing imports for the same project.
- [ ] P3.065 Add test for populated row on a different app sheet.
- [ ] P3.066 Add test for an unassigned item blocking upload.
- [ ] P3.067 Add test for uncoded but populated resource row blocking upload.
- [ ] P3.068 Add test for second upload after deletion of all imported rows.
- [ ] P3.069 Close and reopen IndexedDB; compare Blob bytes with original bytes.
- [ ] P3.070 Close and reopen workspace; verify source IDs, sheet names and mapping.
- [ ] P3.071 Run all repository tests, lint and build.
- [ ] P3.GATE Import is atomic, restart-safe, and impossible for populated or already-linked projects.

### Phase 4 — duplicate, delete, backup/restore, and old-version continuity

- [ ] P4.001 Read every lifecycle repository function listed in section 2.
- [ ] P4.002 Locate project backup schema version in `ProjectsPage.jsx`.
- [ ] P4.003 Locate full-workspace backup schema version in `SettingsPage.jsx`.
- [ ] P4.004 Locate backup version acceptance in `validation.js`.
- [ ] P4.005 Locate backup migration behavior in `migrations.js`.
- [ ] P4.006 Locate backup size enforcement in `backupSerialization.js`.
- [ ] P4.007 Locate Blob-to-base64 conversion patterns in `attachmentBackup.js`.
- [ ] P4.008 Define schema version 8 for new project JSON backups.
- [ ] P4.009 Define schema version 8 for new all-projects JSON backups.
- [ ] P4.010 Continue accepting existing backup schema versions 1 through 7.
- [ ] P4.011 Avoid rewriting old backups unless user requests restore/import.
- [ ] P4.012 Validate workbook metadata shape in v8 project backup.
- [ ] P4.013 Validate workbook metadata shape in v8 all-projects backup.
- [ ] P4.014 Require at most one workbook per project in backup.
- [ ] P4.015 Validate workbook references point to existing project ownership.
- [ ] P4.016 Validate source IDs and original coordinates for uniqueness in backup.
- [ ] P4.017 Validate `sheetNames[selectedSheetIndex] === selectedSheetName`.
- [ ] P4.018 Validate mapping values and required code/quantity destinations.
- [ ] P4.019 Validate original bytes/base64 presence when metadata exists.
- [ ] P4.020 Validate decoded `.xlsx` Blob size against the agreed upload cap.
- [ ] P4.021 Do not assume JSON `Blob` serialization works without explicit conversion.
- [ ] P4.022 Include per-project workbook metadata/bytes in `exportProjectSnapshot`.
- [ ] P4.023 Include all linked workbook metadata/bytes in `exportAllProjectsSnapshot`.
- [ ] P4.024 Encode Blob outside a read transaction, after taking consistent snapshot.
- [ ] P4.025 Preserve source workbook filename and exact binary bytes in JSON roundtrip.
- [ ] P4.026 Enforce 100 MiB JSON backup bound and give a clear oversize error.
- [ ] P4.027 Do not silently omit one workbook to satisfy backup size bound.
- [ ] P4.028 Update both backup creators' explicit schema version to 8.
- [ ] P4.029 Update `migrateBackup` to recognize already-v8 backups.
- [ ] P4.030 Leave pre-v8 backup projects unlinked by default.
- [ ] P4.031 Decode/validate v8 workbook bytes before starting restore transaction.
- [ ] P4.032 Remap source project ID on import-as-new.
- [ ] P4.033 Remap workbook ID on import-as-new.
- [ ] P4.034 Remap every imported `sourceItemId` on import-as-new.
- [ ] P4.035 Remap IDs on assigned CostRows during import-as-new.
- [ ] P4.036 Remap IDs on unassigned items and their resource rows.
- [ ] P4.037 Remap `reportItemText` keys to new source IDs.
- [ ] P4.038 Remap all reference-list source IDs to the same new IDs.
- [ ] P4.039 Keep original Excel row/worksheet and code unchanged on project import.
- [ ] P4.040 Insert project/sheets/workbook records in one import-as-new transaction.
- [ ] P4.041 Add workbook tables to `replaceAllProjects` transaction.
- [ ] P4.042 Clear old workbook records when restoring a legacy workspace backup.
- [ ] P4.043 Restore v8 workbook metadata and Blob with all projects atomically.
- [ ] P4.044 Ensure restore validation fails before clearing existing local data.
- [ ] P4.045 Update `duplicateProject` to clone linked workbook Blob once.
- [ ] P4.046 Remap duplicate-project source IDs across sheets/unassigned/metadata.
- [ ] P4.047 Remap duplicate-project `reportItemText` keys consistently.
- [ ] P4.048 Preserve original workbook bytes across project duplication.
- [ ] P4.049 Preserve exact original Excel row refs across project duplication.
- [ ] P4.050 Add linked-sheet rejection in `duplicateSheet` repository path.
- [ ] P4.051 Show sheet-duplication refusal in `SheetTabs.jsx` UI.
- [ ] P4.052 Preserve normal sheet duplication for unlinked sheets/projects.
- [ ] P4.053 Add both new tables to `deleteProject` transaction.
- [ ] P4.054 Add both new tables to `deleteAllLocalData` transaction.
- [ ] P4.055 Ensure imported item deletion alone never deletes workbook records.
- [ ] P4.056 Ensure failed delete transaction does not orphan Blob unexpectedly.
- [ ] P4.057 Test v7 project import after v8 support is introduced.
- [ ] P4.058 Test v7 full-workspace restore after v8 support is introduced.
- [ ] P4.059 Test v8 project export/import with two duplicate BOQ Codes.
- [ ] P4.060 Test v8 workspace backup with two workbook-linked projects.
- [ ] P4.061 Test workbook byte equivalence after backup/restore.
- [ ] P4.062 Test duplicate project yields distinct internal source IDs.
- [ ] P4.063 Test duplicate project retains the correct workbook/template.
- [ ] P4.064 Test linked-sheet duplicate refusal leaves source unchanged.
- [ ] P4.065 Test deletion removes metadata and Blob without touching other projects.
- [ ] P4.066 Test all-data deletion removes metadata and Blob.
- [ ] P4.067 Test malformed base64 aborts before modifying current projects.
- [ ] P4.068 Test oversized backup presents a clear, recoverable error.
- [ ] P4.069 Run existing RFI, image, report and migration backup tests.
- [ ] P4.070 Run full JS tests, lint and build.
- [ ] P4.GATE No project lifecycle action silently loses, misassigns or duplicates an original workbook reference.

### Phase 5 — Cost Load controls and original workbook viewer

- [ ] P5.001 Add one compact `.toolbar-group` to `CostLoadPage.jsx`.
- [ ] P5.002 Keep existing toolbar tools and `ExcelExchangeControls` in place.
- [ ] P5.003 Label four controls exactly as requested in section 3.
- [ ] P5.004 Use existing `tool-button` and toolbar divider styles.
- [ ] P5.005 Add a hidden file input accepting only `.xlsx`.
- [ ] P5.006 Provide visible disabled explanation for Upload BOQ in nonempty project.
- [ ] P5.007 Provide visible disabled explanation for second upload into linked project.
- [ ] P5.008 Disable Preview Original BOQ if no saved workbook exists.
- [ ] P5.009 Disable Download Priced BOQ if no saved workbook exists.
- [ ] P5.010 Keep Pricing Factor visually distinct from existing COST totals.
- [ ] P5.011 Manage loading, parse failure and commit failure as different states.
- [ ] P5.012 Clear the browser file input value after selection to allow reselecting.
- [ ] P5.013 Prevent double import commits while busy.
- [ ] P5.014 Cancel an abandoned upload dialog without database writes.
- [ ] P5.015 Make worksheet selection a required user action.
- [ ] P5.016 Show selected worksheet names in the same order as Excel.
- [ ] P5.017 Show exact Excel row numbers and column letters in import sample.
- [ ] P5.018 Show first/last Excel row inputs with validation feedback.
- [ ] P5.019 Show seven manual mapping selectors with editable defaults.
- [ ] P5.020 Include `Unmapped` only for five optional fields.
- [ ] P5.021 Explain that client Rate is not imported as resource COST.
- [ ] P5.022 Show skipped-row counts/reasons without repeated confirmation dialogs.
- [ ] P5.023 Show blocking validation errors before enabling Import.
- [ ] P5.024 Show success summary with imported row count.
- [ ] P5.025 Add `src/features/upload-boq/OriginalBoqPreview.jsx`.
- [ ] P5.026 Load stored Blob lazily only when preview opens.
- [ ] P5.027 Parse workbook once per open preview session.
- [ ] P5.028 Release parsed view data when dialog closes or project changes.
- [ ] P5.029 List workbook worksheets in original order.
- [ ] P5.030 Allow sheet switching without committing any edit.
- [ ] P5.031 Render Excel row number headers.
- [ ] P5.032 Render Excel column-letter headers including AA and later.
- [ ] P5.033 Provide horizontal worksheet scrolling.
- [ ] P5.034 Provide vertical worksheet scrolling.
- [ ] P5.035 Provide bounded zoom-in and zoom-out controls.
- [ ] P5.036 Render basic cell text or cached formula result read-only.
- [ ] P5.037 Indicate formula when no cached display result is available.
- [ ] P5.038 Reproduce basic widths/heights/fill/font/alignment where supported.
- [ ] P5.039 Reproduce merges only when top-left anchor is visible and safe.
- [ ] P5.040 Never render duplicate editable inputs for merged cells.
- [ ] P5.041 Use row virtualization for large populated regions.
- [ ] P5.042 Use column windowing/clipping for very wide worksheets.
- [ ] P5.043 Avoid rendering millions of cells for sparse distant ranges.
- [ ] P5.044 Preserve sticky header visibility during scrolling if practical.
- [ ] P5.045 Use React escaping for displayed cell strings.
- [ ] P5.046 Keep preview controls accessible by keyboard.
- [ ] P5.047 Reuse `Modal` focus restore and Escape behavior.
- [ ] P5.048 Keep zoom/view changes in local UI state only.
- [ ] P5.049 Ensure preview code contains no IndexedDB write calls.
- [ ] P5.050 Add a clear loading state for workbook parsing.
- [ ] P5.051 Add a clear damaged/unavailable workbook message.
- [ ] P5.052 Document unsupported image/chart/conditional-format preview fidelity.
- [ ] P5.053 Test multiple sheets and their switching.
- [ ] P5.054 Test row/column headings past Z.
- [ ] P5.055 Test read-only behavior with keyboard and mouse.
- [ ] P5.056 Test merged-cell display for fixture.
- [ ] P5.057 Test large sheet scrolling without mounting all cells.
- [ ] P5.058 Test browser reopen and original Blob preview.
- [ ] P5.059 Test original Blob bytes before and after preview.
- [ ] P5.060 Verify dark/light styles in existing design system.
- [ ] P5.061 Run UI-adjacent JS tests, lint and build.
- [ ] P5.GATE All controls are inside Cost Load; original viewer is offline, responsive and strictly read-only.

### Phase 6 — project Pricing Factor and sale-price projection

- [ ] P6.001 Add a pure `effectivePricingFactor(project)` returning 1 for absent legacy setting.
- [ ] P6.002 Reject null, empty string and whitespace as edited Pricing Factor.
- [ ] P6.003 Reject zero and negative Pricing Factor.
- [ ] P6.004 Reject Pricing Factor greater than one.
- [ ] P6.005 Reject NaN and infinity.
- [ ] P6.006 Accept 1 and a positive factor less than one.
- [ ] P6.007 Keep project setting per project, not per sheet or app globally.
- [ ] P6.008 Implement a narrow transactional Pricing Factor update in repository.
- [ ] P6.009 Read latest project inside factor transaction before patching only this field.
- [ ] P6.010 Preserve concurrent unassigned-items and active-sheet changes.
- [ ] P6.011 Validate patched project with its current sheets.
- [ ] P6.012 Update project `updatedAt` without discarding other metadata.
- [ ] P6.013 Sync saved project into `workspaceStore` only after successful write.
- [ ] P6.014 Show current effective factor as 1.00 on a newly imported project.
- [ ] P6.015 Show inline validation feedback without silently clamping input.
- [ ] P6.016 Keep invalid draft editable while retaining last valid saved factor.
- [ ] P6.017 Ensure export reads persisted factor, not unsaved input draft.
- [ ] P6.018 Label factor as cost share, not markup percentage.
- [ ] P6.019 State example `0.65` means cost is 65% of sale.
- [ ] P6.020 Keep cost figures displayed by Cost Load unchanged after factor edit.
- [ ] P6.021 Keep Report COST summary unchanged after factor edit.
- [ ] P6.022 Keep Resources resource rates unchanged after factor edit.
- [ ] P6.023 Create pure `src/features/upload-boq/boqPricing.js`.
- [ ] P6.024 Receive immutable project/sheets/unassigned/metadata as planner inputs.
- [ ] P6.025 Index all assigned imported resource rows by `sourceItemId` once.
- [ ] P6.026 Index all unassigned imported resource rows by `sourceItemId` once.
- [ ] P6.027 Iterate reference list rather than app visible/sorted rows.
- [ ] P6.028 Detect absent source ID in app as deleted/orphaned reference.
- [ ] P6.029 Detect source ID present in more than one logical location as conflict.
- [ ] P6.030 Detect a reference pointing to missing workbook ownership as conflict.
- [ ] P6.031 Detect current line with null `boqQty` as unpriced/conflicted.
- [ ] P6.032 Detect differing quantities inside same imported item as conflict.
- [ ] P6.033 Detect current BOQ quantity changed from `importBoqQty` as conflict.
- [ ] P6.034 Accept all lines with quantity zero matching imported zero.
- [ ] P6.035 Use existing `getUsedCost` for each resource row.
- [ ] P6.036 Respect a finite `override`, including override zero.
- [ ] P6.037 Mark missing `cqbi`/`cr`/`rate` with no override as unpriced.
- [ ] P6.038 Do not replace missing used cost with zero during aggregation.
- [ ] P6.039 Sum finite used unit costs within one imported ID.
- [ ] P6.040 Reject nonfinite accumulated unit cost.
- [ ] P6.041 Do not use original workbook's Rate for unit cost.
- [ ] P6.042 Compute full-precision sale by dividing unit cost by factor exactly once.
- [ ] P6.043 Reject nonfinite division result.
- [ ] P6.044 Round sale unit to two decimal currency units with tested helper.
- [ ] P6.045 Multiply rounded sale unit by unchanged imported quantity.
- [ ] P6.046 Round sale total to two decimal currency units with same helper.
- [ ] P6.047 Keep selling unit/total as numbers for Excel numeric cells.
- [ ] P6.048 Read current Reports Remark by imported ID for assigned items.
- [ ] P6.049 Read current unassigned item's remark by imported ID when moved.
- [ ] P6.050 Never use CostRow resource remark as client's summary remark.
- [ ] P6.051 Distinguish `status='priced'` from `status='unpriced'` and `status='conflict'`.
- [ ] P6.052 Include zero-cost item under priced, not unpriced.
- [ ] P6.053 Include missing-reference item in separate missing-reference count.
- [ ] P6.054 Return structured reason codes plus readable message for each item.
- [ ] P6.055 Return original sheet name and Excel row for every plan entry.
- [ ] P6.056 Return current app code separately from original Excel code.
- [ ] P6.057 Include factor and rounding policy in plan summary.
- [ ] P6.058 Test `finalUnitCost=100`, `factor=0.65`, `qty=500` results.
- [ ] P6.059 Test `factor=1` leaves numerical cost-to-sale unit unchanged before rounding.
- [ ] P6.060 Test explicit zero-cost override and nonzero quantity.
- [ ] P6.061 Test zero quantity with valid nonzero unit cost.
- [ ] P6.062 Test missing resource cost with zero quantity remains unpriced.
- [ ] P6.063 Test multiple resource lines with matching quantities and overrides.
- [ ] P6.064 Test one missing resource line prevents pricing all item lines.
- [ ] P6.065 Test mismatched line quantities yield a conflict.
- [ ] P6.066 Test modified original BOQ quantity yields a conflict.
- [ ] P6.067 Test duplicate codes price to distinct source refs.
- [ ] P6.068 Test deleted imported item is never priced by matching current code.
- [ ] P6.069 Test moved imported item retains original Excel destination.
- [ ] P6.070 Test edited internal BOQ code retains original Excel destination.
- [ ] P6.071 Test factor change recomputes sale without mutating cost rows.
- [ ] P6.072 Test factor bounds and malformed input in pure validation.
- [ ] P6.073 Test rounding midpoint, negative number, decimal quantity and overflow.
- [ ] P6.074 Test source remark updated from Report appears in plan.
- [ ] P6.075 Run old calculation, Report, Resource tests plus pricing tests.
- [ ] P6.076 Run lint and build after factor UI is wired.
- [ ] P6.GATE Factor lives per project and sale projection is correct without altering any existing COST data or formulas.

### Phase 7 — export conflict detection, Excel qualification, and priced download

- [ ] P7.001 Create `src/features/upload-boq/boqPricedExport.js`.
- [ ] P7.002 Keep snapshot validation and Excel mutation in separate testable functions.
- [ ] P7.003 Load a **fresh** copy of stored original Blob for each export attempt.
- [ ] P7.004 Do not modify original Blob record or retain priced copy in IndexedDB.
- [ ] P7.005 Confirm source worksheet index exists in the parsed original workbook.
- [ ] P7.006 Confirm source worksheet name matches the stored index.
- [ ] P7.007 Confirm referenced original row is a positive integer in selected range.
- [ ] P7.008 Confirm each original Code cell matches its saved import fingerprint.
- [ ] P7.009 Confirm each original Quantity cell matches its saved numeric import value.
- [ ] P7.010 Never match a source row using a current app BOQ code search.
- [ ] P7.011 Never match a source row using displayed Report order.
- [ ] P7.012 Validate workbook mapping again during export, not just import.
- [ ] P7.013 Resolve Rate destination only from stored mapping.
- [ ] P7.014 Resolve Total Amount destination only from stored mapping.
- [ ] P7.015 Resolve Remark destination only from stored mapping.
- [ ] P7.016 Skip unmapped optional export fields without guessing a fallback.
- [ ] P7.017 Count unmapped Rate/Amount/Remark omissions explicitly.
- [ ] P7.018 Mark item unwritable if both Rate and Amount destinations are unmapped.
- [ ] P7.019 Detect duplicate target cell address among planned writes.
- [ ] P7.020 Detect a destination colliding with mapped Code/Quantity cells.
- [ ] P7.021 Detect merged-child target and refuse that item.
- [ ] P7.022 Detect destination formula and refuse that item.
- [ ] P7.023 Detect protected worksheet/locked destination and refuse that item.
- [ ] P7.024 Detect unsupported cell value type at destination and refuse that item.
- [ ] P7.025 Detect stale or corrupt source reference and refuse that item.
- [ ] P7.026 Show literal client value overwrite warning when destination is populated.
- [ ] P7.027 Write no fields for a conflicting item, including Remark.
- [ ] P7.028 Write no fields for a missing/unpriced item, including Remark.
- [ ] P7.029 Leave skipped original source rows untouched.
- [ ] P7.030 Leave unselected original worksheets untouched in supported fixtures.
- [ ] P7.031 Leave original Description and Quantity cells untouched.
- [ ] P7.032 Set mapped Rate cell to finite rounded numeric sale unit.
- [ ] P7.033 Set mapped Amount cell to finite rounded numeric sale total.
- [ ] P7.034 Set mapped Remark cell to current Reports Remark if mapped.
- [ ] P7.035 Do not write original client Rate back into any CostRow.
- [ ] P7.036 Preserve existing numeric style/format when sensible.
- [ ] P7.037 Apply minimal `0.00` number format only when required on written cells.
- [ ] P7.038 Never restyle entire worksheet to make export appear consistent.
- [ ] P7.039 Keep worksheet names and order after ExcelJS serialization.
- [ ] P7.040 Keep merged ranges and basic styles in qualified fixtures.
- [ ] P7.041 Keep unrelated formulas in qualified fixtures.
- [ ] P7.042 Keep existing quantity numeric/formula cell unchanged.
- [ ] P7.043 Do not promise ExcelJS recalculates unrelated formulas.
- [ ] P7.044 Create explicit ExcelJS round-trip preservation fixture tests.
- [ ] P7.045 Check sheets, rows, cells and styles before/after template rewrite.
- [ ] P7.046 Check formula caches and note any changed cached values.
- [ ] P7.047 Check hidden sheets and print setup where fixtures support them.
- [ ] P7.048 Check conditional formatting/images/charts on representative client files.
- [ ] P7.049 If unsupported feature is unsafe, detect/block such workbook before download.
- [ ] P7.050 Never claim complete Excel feature preservation without fixture evidence.
- [ ] P7.051 Add an export preview component displaying project factor.
- [ ] P7.052 Display imported-item count based on stored references.
- [ ] P7.053 Display priced and unpriced counts separately.
- [ ] P7.054 Display missing-reference and conflict counts separately.
- [ ] P7.055 Display unmapped field count by field.
- [ ] P7.056 Display original Excel row/sheet for each affected item.
- [ ] P7.057 Display both selling unit and total with two decimals.
- [ ] P7.058 Label partial download explicitly when any item is omitted.
- [ ] P7.059 Disable Download when zero items can be written.
- [ ] P7.060 Require an explicit Download confirmation even for complete exports.
- [ ] P7.061 Flush pending grid/Report drafts before computing export snapshot.
- [ ] P7.062 Revalidate factor and ownership after snapshot read.
- [ ] P7.063 Detect plan staleness before actual download.
- [ ] P7.064 Refresh preview and require re-confirmation on changed data.
- [ ] P7.065 Write a new `.xlsx` Blob with MIME matching workbook format.
- [ ] P7.066 Sanitize downloaded filename while retaining readable source basename.
- [ ] P7.067 Ensure `-Priced-BOQ.xlsx` suffix distinguishes original from export.
- [ ] P7.068 Revoke object URL after download in browser-compatible timing.
- [ ] P7.069 Catch writeBuffer failure without modifying IndexedDB.
- [ ] P7.070 Test default E/F/G destinations.
- [ ] P7.071 Test shifted AA/AB/AC destinations.
- [ ] P7.072 Test one omitted mapping without writing to guessed column.
- [ ] P7.073 Test duplicate original BOQ Codes yield different rates on correct rows.
- [ ] P7.074 Test item movement/reordering does not change original row target.
- [ ] P7.075 Test formula/merge destination conflicts and no partial writes.
- [ ] P7.076 Test existing literal overwrite warning and resulting cell value.
- [ ] P7.077 Test zero-cost item writes numeric zero, not blank cell.
- [ ] P7.078 Test unpriced item retains old client Rate/Amount/Remark.
- [ ] P7.079 Test export does not alter saved original Blob bytes.
- [ ] P7.080 Run Excel fixture tests, all relevant JS tests, lint and build.
- [ ] P7.GATE Download succeeds only for safe items from the preserved original, and preview matches generated cells.

### Phase 8 — regression, performance, and release verification

- [ ] P8.001 Create a brand-new empty project and import a prepared fixture.
- [ ] P8.002 Confirm Upload BOQ enabled before import and disabled afterward.
- [ ] P8.003 Confirm imported items visible in Cost Load and Report.
- [ ] P8.004 Confirm imported Code and Quantity agree across both pages.
- [ ] P8.005 Confirm imported Unit and Description agree with mapped source.
- [ ] P8.006 Confirm imported Remark is editable through existing Smart Writing.
- [ ] P8.007 Confirm Resources remains cost-oriented, not sale-oriented.
- [ ] P8.008 Estimate one imported item with an ordinary resource rate.
- [ ] P8.009 Estimate another imported item with an explicit cost override.
- [ ] P8.010 Leave a third imported item intentionally unpriced.
- [ ] P8.011 Verify factor 1.00 export preview.
- [ ] P8.012 Change factor to 0.65 and verify updated sale preview.
- [ ] P8.013 Verify existing COST figures do not change after factor edit.
- [ ] P8.014 Export safe subset and inspect numeric cells in Excel-compatible viewer.
- [ ] P8.015 Verify intentionally unpriced original workbook rows unchanged.
- [ ] P8.016 Verify skipped original rows unchanged.
- [ ] P8.017 Verify other original worksheets and tab order unchanged.
- [ ] P8.018 Verify duplicate BOQ Codes receive item-specific prices/remarks.
- [ ] P8.019 Reorder Cost Load resource rows and re-export.
- [ ] P8.020 Move an imported item between app sheets and re-export.
- [ ] P8.021 Move an imported item to unassigned and back; re-export.
- [ ] P8.022 Rename an app BOQ Code and verify original Excel row target remains.
- [ ] P8.023 Delete an imported item and verify its original row stays untouched.
- [ ] P8.024 Try to duplicate a linked sheet; verify refusal.
- [ ] P8.025 Duplicate linked project and verify cloned workbook ownership.
- [ ] P8.026 Delete cloned project; verify original project workbook remains.
- [ ] P8.027 Try legacy Import Excel replacement in linked project; verify refusal.
- [ ] P8.028 Try legacy Import Excel replacement in old project; verify old behavior.
- [ ] P8.029 Attempt Upload BOQ in populated old project; verify disabled reason.
- [ ] P8.030 Try direct repository import into populated project; verify refusal.
- [ ] P8.031 Try a second upload into linked project after imported rows deleted.
- [ ] P8.032 Restart app and verify original preview and factor persist.
- [ ] P8.033 Restart app and verify export uses exact saved original workbook.
- [ ] P8.034 Test an empty workbook and a workbook without worksheets.
- [ ] P8.035 Test worksheets with interleaved blank rows.
- [ ] P8.036 Test missing Code and missing Quantity separately.
- [ ] P8.037 Test quantity zero, decimals, cached formula and uncached formula.
- [ ] P8.038 Test optional columns all blank or unmapped.
- [ ] P8.039 Test code with text leading zeroes.
- [ ] P8.040 Test factor invalid inputs and recovery after correction.
- [ ] P8.041 Test incomplete item cost and explicit zero-cost item.
- [ ] P8.042 Test changed quantity conflict and no incorrect export.
- [ ] P8.043 Test unmapped Rate and Amount and explicit export omissions.
- [ ] P8.044 Test corrupted/missing workbook Blob and safe error.
- [ ] P8.045 Test corrupted/missing source reference and safe omission.
- [ ] P8.046 Test source formula/merge/formatting preservation fixtures.
- [ ] P8.047 Verify original workbook Blob hash never changes after export.
- [ ] P8.048 Export project backup and import as new; verify source links.
- [ ] P8.049 Export full-workspace backup and restore; verify source links.
- [ ] P8.050 Restore a pre-feature backup; verify projects still load.
- [ ] P8.051 Test quota/storage failure before and during import transaction.
- [ ] P8.052 Test export failure leaves original and current costs untouched.
- [ ] P8.053 Test two projects opened sequentially never share preview cache/Blob.
- [ ] P8.054 Generate a realistic 1,000-row `.xlsx` for timing.
- [ ] P8.055 Generate a realistic 2,000-row `.xlsx` for timing.
- [ ] P8.056 Measure parsing time without mixing in React rendering time.
- [ ] P8.057 Measure import transaction time and avoid per-row DB writes.
- [ ] P8.058 Measure Report summary render cost after importing 2,000 items.
- [ ] P8.059 Measure original preview scroll performance at 2,000 rows.
- [ ] P8.060 Measure export preview and serialization at 2,000 rows.
- [ ] P8.061 Investigate measurable frame stalls before adding worker complexity.
- [ ] P8.062 Verify single-file offline build has no runtime network fetches.
- [ ] P8.063 Verify lazy ExcelJS import works in packaged build offline.
- [ ] P8.064 Verify dialogs on keyboard-only navigation.
- [ ] P8.065 Verify visible validation feedback is not conveyed by color alone.
- [ ] P8.066 Verify long filename and long BOQ descriptions do not break layout.
- [ ] P8.067 Verify all toolbar buttons remain usable at ordinary viewport widths.
- [ ] P8.068 Run every `.test.js` file with `node --test`.
- [ ] P8.069 Run `npm run lint` and resolve feature-introduced violations.
- [ ] P8.070 Run `npm run build` and resolve feature-introduced errors.
- [ ] P8.071 Review diff for accidental changes to existing COST formulas.
- [ ] P8.072 Review diff for unintended dependency or lockfile changes.
- [ ] P8.073 Review diff for generated binaries or unneeded fixtures.
- [ ] P8.074 Confirm only intended persisted schema changes were made.
- [ ] P8.075 Document supported `.xlsx` subset and export limitations in UI help.
- [ ] P8.076 Document currency rounding policy in export preview.
- [ ] P8.077 Document partial-export meaning in export preview.
- [ ] P8.078 Document backup size limits when multiple original workbooks exist.
- [ ] P8.079 Report code changes, tests, benchmarks and limitations to user.
- [ ] P8.080 Do not claim completion for an untested source-workbook feature.
- [ ] P8.GATE Existing projects behave as before; every approved feature acceptance case passes without wrong-row or silent workbook loss.
