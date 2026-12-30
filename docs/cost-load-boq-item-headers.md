# Feature: BOQ item headers in Cost Load

> Implementation instructions for an AI coding agent. Follow the steps in order.
> Do not change anything outside the scope listed here.

## Goal
Add a toolbar toggle button **"Show BOQ Headers" / "Hide BOQ Headers"** to the Cost Load page
(`src/pages/CostLoadPage.jsx`). When ON, every BOQ item group in the cost grid gets a full‑width
header band placed directly above its first visible row, showing:

- **BOQ code**
- **Description** (same source the Reports page uses)
- **BOQ Qty** (+ unit when known)

The breakdown rows (resources) stay exactly as they are under the header. When OFF, the grid looks
exactly like today. The header is not a data row: it is not selectable as a grid cell and not part of
copy/paste, filters, sorting, row numbering, totals, or Excel export.

**The description is shared with the Reports page (two‑way sync).** There is only ONE stored
description per BOQ item — the same one the Reports page shows and edits:
- If the user edits the description on the Reports page → the Cost Load header shows the new text.
- If the user edits the description in the Cost Load header → the Reports page shows the new text.

Do NOT create a new field or a copy of the description. Both pages must read and write the same
storage through the same helper (`writeReportDescription`, see Step 3A).

## Rules (do not break these)
- Do NOT add rows to `sheet.data.rows`. Do NOT change the database schema or `DATABASE_SCHEMA_VERSION`.
- Do NOT change `rowModel` indexes. Keyboard navigation, selection, the fill handle and find/replace all
  rely on `virtualRow.index === rowModel index`. The header must live **inside** the existing row
  element, using the same technique already used for the image gallery.
- The toggle is a UI preference only; persist it in `localStorage` like `showImages`.
- Keep the code style of each file you edit (compact JSX, no new libraries).

## Existing code to reuse
| What | Where |
|---|---|
| Page toolbar, `showImages` toggle + localStorage pattern | `src/pages/CostLoadPage.jsx` (`showImages` state ~line 54, `toggleImages` ~line 182, "View" toolbar group ~line 304, `<CostGrid … showImages={showImages} />` ~line 321) |
| Grid rendering, virtual rows, gallery injected inside a row | `src/features/cost-grid/CostGrid.jsx` (row render loop ~line 1601; gallery `<div className="boq-image-gallery-row" style={{gridColumn:'1 / -1'}}>` ~line 1735) |
| Group detection (`startsGroup` per row id) | `visibleBoqGroups()` in `src/features/cost-grid/gridViewModel.js` |
| Row re-measure on layout change | `rowLayoutSignatures()` in `gridViewModel.js` + the `useLayoutEffect` in `CostGrid.jsx` (~line 563) that calls `virtualizer.measureElement` for changed rows |
| Item identity | `itemKey(row, sheetId)` in `src/domain/boqItemIdentity.js` (`import:<sourceItemId>` or legacy by code) |
| Description lookup (same as Reports) | `src/domain/reportRows.js` ~lines 27‑37: imported item → `sheet.data.reportItemText?.[sourceItemId]?.description`, legacy item → `sheet.data.reportDescriptions?.[normalizedCode]` |
| Description write (used by Reports) | `writeReportDescription(draftSheetData, boqCode, value, sourceItemId)` in `src/domain/reportDescriptions.js` — normalises text, enforces `DESCRIPTION_LIMIT`, writes to `reportItemText[sourceItemId].description` for imported items or `reportDescriptions[code]` for legacy items, and deletes empty entries. Reports calls it in `src/pages/ReportsPage.jsx` ~line 638 |
| Saving sheet changes (undo/redo + autosave) | `useWorkspaceStore.getState().mutateSheet(sheetId, (draft) => …)` — same call `CostLoadPage.jsx` uses for report remarks (~line 368) |
| Unit for imported items | `sheet.data.reportItemText?.[sourceItemId]?.unit` |
| Quantity rule (same as Reports) | max of `row.boqQty` over the item's rows (`maxBoqQty` in `src/domain/boqItemCostSummary.js`) |
| Number formatting | `formatNumber(value, { decimals: preferences?.quantityDecimals, useGrouping: preferences?.useGrouping })` from `src/domain/calculations.js` (already imported/used in `CostGrid.jsx` via `preferences`) |
| Code normalisation | `normalizeBoqCode` from `src/domain/normalization.js` |
| Tests | `node:test` + `node:assert/strict`, e.g. `src/features/cost-grid/gridViewModel.test.js` |

## Steps

### Step 1 — Pure helper in `src/features/cost-grid/gridViewModel.js`
Add and export:
```js
export function boqItemHeaders(visibleRows, sheetData)
```
- Walk `visibleRows` in order using the same grouping key as `visibleBoqGroups`
  (`row.sourceItemId ? 'import:' + row.sourceItemId : 'legacy:' + normalizeBoqCode(row.boqCode)`;
  skip rows that have no code and no `sourceItemId`, and reset the "previous key" on them exactly like
  `visibleBoqGroups` does).
- For the **first row of each contiguous visible group**, set `result.set(row.id, header)` where
  `header = { code, description, quantity, unit }`:
  - `code`: `normalizeBoqCode(row.boqCode)`
  - `description`: `row.sourceItemId ? sheetData.reportItemText?.[row.sourceItemId]?.description ?? '' : sheetData.reportDescriptions?.[code] ?? ''`
  - `quantity`: max finite `boqQty` among **all** rows of that item in `sheetData.rows`
    (not only the visible ones), otherwise `null`. Precompute a `Map<itemKey, maxQty>` once
    (one pass over `sheetData.rows`) — do not loop over all rows per group.
  - `unit`: `row.sourceItemId ? sheetData.reportItemText?.[row.sourceItemId]?.unit ?? '' : ''`
- Return `Map<rowId, header>`.

### Step 2 — Include the header in layout signatures
Change the signature to
```js
export function rowLayoutSignatures(visibleRows, showImages, lastVisibleIndexes, attachmentsByCode, headers = null)
```
and add the header to the signature array, e.g.
`JSON.stringify([row.resource ?? '', row.remark ?? '', galleryCount, headers?.get(row.id) ?? null])`.
This makes the existing `useLayoutEffect` re-measure rows when headers are toggled or the
description/qty changes. Existing callers/tests that pass 4 arguments must keep working.

### Step 3 — `src/features/cost-grid/CostGrid.jsx`
1. Add prop `showBoqHeaders = false` to the `CostGrid({ … })` destructuring.
2. Import `boqItemHeaders` from `./gridViewModel.js`. Compute it **before** `rowLayoutSignatures`:
   ```js
   const boqHeaders = useMemo(() => showBoqHeaders ? boqItemHeaders(visibleRows, sheet.data) : null, [showBoqHeaders, visibleRows, sheet.data])
   ```
   and pass `boqHeaders` as the 5th argument to `getRowLayoutSignatures(...)` (add it to that memo's deps).
3. In the row render loop, get `const boqHeader = boqHeaders?.get(row.id)` and, right after the opening
   `<div role="row" …>` and **before** `<span className="row-gutter">`, render:
   ```jsx
   {boqHeader && <div className="boq-item-header" style={{ gridColumn: '1 / -1' }} aria-hidden="true" onPointerDown={(event) => event.stopPropagation()}>
     <strong className="boq-item-header-code">{boqHeader.code || 'Unassigned'}</strong>
     <span className="boq-item-header-description" title={boqHeader.description}>{boqHeader.description || '—'}</span>
     <span className="boq-item-header-qty"><small>BOQ Qty</small> {formatNumber(boqHeader.quantity, { decimals: preferences?.quantityDecimals, useGrouping: preferences?.useGrouping }) || '—'}{boqHeader.unit ? ` ${boqHeader.unit}` : ''}</span>
   </div>}
   ```
   Because the row is a CSS grid, `gridColumn: '1 / -1'` puts the header on its own line on top and
   the gutter + cells flow onto the next grid line — the same mechanism as the gallery below the row.
   Make sure `formatNumber` is imported in this file (check first; add the import from
   `../../domain/calculations.js` only if missing).
4. Keep the header outside any `role="gridcell"` so it never participates in selection, copy or find.
5. Add a `useLayoutEffect` that runs when `showBoqHeaders` changes and calls `virtualizer.measure()`
   followed by `measureElement` on all `[data-index]` elements — copy the existing `rowHeight` effect
   (~line 583) and use a `useRef` to skip the first run.

### Step 3A — Edit the description from the header (two‑way sync with Reports)
1. **Reading** is already shared: Step 1 reads the description from `reportItemText` / `reportDescriptions`,
   exactly like `src/domain/reportRows.js`. Because the header is computed from `sheet.data` in a
   `useMemo`, any change saved from the Reports page appears automatically when the user comes back
   to Cost Load (the workspace store holds the same `sheet.data`). Do not cache the description anywhere else.
2. **Writing** from Cost Load: make the description part of the header editable.
   - Double‑click (or click a small pencil button) on `.boq-item-header-description` switches it to a
     `<textarea>` (or `<input>`) pre‑filled with the current description.
   - `Enter` (without Alt/Shift) or blur → save. `Escape` → cancel and restore the old text.
     `Alt+Enter` inserts a line break (same convention as multiline cells in the grid).
   - Save with the SAME helper Reports uses, through the store so autosave and undo/redo work:
     ```js
     import { writeReportDescription } from '../../domain/reportDescriptions.js'
     // …
     try {
       useWorkspaceStore.getState().mutateSheet(sheet.id, (draft) => {
         writeReportDescription(draft, boqHeader.code, nextText, boqHeader.sourceItemId ?? null)
       })
     } catch (error) { notify(error.message, 'error') } // e.g. text longer than DESCRIPTION_LIMIT
     ```
     (Check how `mutateSheet` is already imported/used in `CostGrid.jsx`; reuse that instead of adding a
     second import path if one exists. `draft` is `sheet.data`, the same object Reports passes.)
   - For this, add `sourceItemId: row.sourceItemId ?? null` to the header object returned in Step 1.
   - Skip the write if the text did not change.
3. **Read‑only revisions**: when the cost revision is released (`project.costRevisionState === 'released'`,
   i.e. `costReadOnly` in `CostLoadPage.jsx`), the description must NOT be editable — show it as plain
   text. Pass a `readOnly` / `costReadOnly` flag into `CostGrid` if it is not already available there.
4. **Keyboard isolation**: while the header editor is focused, grid shortcuts must not fire. Call
   `event.stopPropagation()` in the editor's `onKeyDown`, `onPaste`, `onCopy`, `onCut` and `onPointerDown`
   so the grid's `onKeyDown`/clipboard handlers on `.grid-spacer` do not run. Remove `aria-hidden="true"`
   from the header when it contains an editor and give the editor
   `aria-label={\`Description for BOQ ${boqHeader.code}\`}`.
5. **Row height**: while editing, after the textarea grows, call `virtualizer.measureElement` on the
   row element (same as the existing textarea effect ~line 603 in `CostGrid.jsx`). The layout signature
   from Step 2 already includes the description, so the row is re‑measured after saving.
6. **Unassigned rows** (no code and no `sourceItemId`) have no header, so nothing to edit.

### Step 4 — `src/pages/CostLoadPage.jsx`
1. State with persistence, copying the `showImages` pattern. Put the `useState` next to the
   `showImages` one (hooks must run before the early `return`s in this component):
   ```js
   const [showBoqHeaders, setShowBoqHeaders] = useState(() => { try { return localStorage.getItem('boq-cost-load-show-boq-headers') === 'true' } catch { return false } })
   ```
   and next to `toggleImages`:
   ```js
   const toggleBoqHeaders = () => setShowBoqHeaders((current) => {
     const next = !current
     try { localStorage.setItem('boq-cost-load-show-boq-headers', String(next)) } catch { /* Keep the in-memory preference. */ }
     return next
   })
   ```
2. In the "View" toolbar group, add next to the Hide/Show Images button:
   ```jsx
   <button type="button" className="tool-button" aria-pressed={showBoqHeaders} onClick={toggleBoqHeaders} title="Show a header with BOQ code, description and quantity above each BOQ item">
     <Rows3 aria-hidden="true" />{showBoqHeaders ? 'Hide BOQ Headers' : 'Show BOQ Headers'}
   </button>
   ```
   Add `Rows3` to the existing `lucide-react` import (if this icon does not exist in the installed
   version, use `ListTree` or `Heading`).
3. Pass `showBoqHeaders={showBoqHeaders}` to `<CostGrid … />`.

### Step 5 — CSS in `src/styles/index.css`
Add near the `.grid-row > .boq-image-gallery-row` rule (~line 811):
```css
.grid-row > .boq-item-header { display: flex; align-items: baseline; gap: 14px; min-width: 0; padding: 6px 10px; border-bottom: 1px solid var(--line); background: #e9f1ef; color: var(--ink); font-size: 12px; white-space: nowrap; }
.boq-item-header-code { flex: none; font-weight: 700; }
.boq-item-header-description { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.boq-item-header-qty { flex: none; font-variant-numeric: tabular-nums; }
.boq-item-header-qty small { margin-right: 4px; color: var(--muted); }
.theme-dark .grid-row > .boq-item-header { background: #2c3d46; }
```
Check that existing `.grid-row > span` rules don't affect the header (it is a `div`, so they should not).
Check compact density (`.density-compact`) still looks right.

### Step 6 — Tests in `src/features/cost-grid/gridViewModel.test.js`
Add `node:test` cases for `boqItemHeaders`:
- one header per contiguous group, placed on the first visible row; a non‑contiguous repeat of the same code gets a new header;
- imported item (`sourceItemId`) reads `reportItemText` description + unit; legacy item reads `reportDescriptions[code]`;
- quantity = max `boqQty` across all rows of the item (including rows not in `visibleRows`), `null` when none;
- rows without code and without `sourceItemId` get no header;
- `rowLayoutSignatures` output changes when a headers map is passed vs. not passed.
- Two‑way description sync (pure, no React): take a sheet `data` object, call
  `writeReportDescription(data, code, 'New text', sourceItemId)` (what Cost Load does), then check that
  BOTH `boqItemHeaders(...)` AND `createProjectSummaryRows([sheet])` from `src/domain/reportRows.js`
  return `'New text'` for that item. Do it for an imported item (`sourceItemId`) and for a legacy item (code only).
- Writing an empty string removes the stored description, and both readers return `''`.

## Verification
1. `node --test src/features/cost-grid/gridViewModel.test.js` — all pass. Then run the whole suite: `node --test src`.
2. `npm run lint` and `npm run build` — no errors.
3. `npm run dev`, open a project → Cost Load, and check:
   - **Show BOQ Headers**: each BOQ item shows a band with code / description / qty above its rows.
   - Toggle off: grid identical to before.
   - Reload the page: toggle state is remembered.
   - Arrow keys, click‑select, shift‑select, row gutter selection, fill handle, copy/paste and find/replace still target the correct cells.
   - Apply a column filter and the category filter/sort: headers follow the visible groups.
   - Edit BOQ Qty in a row → header quantity updates.
   - **Reports → Cost Load:** edit a description on the Reports page, go back to Cost Load → the header shows the new text.
   - **Cost Load → Reports:** edit the description in a Cost Load header, open Reports → the same item shows the new text.
   - Reload the app after each edit → the description is still there (saved to IndexedDB).
   - Undo (Ctrl+Z) after editing the description on Cost Load restores the old text on both pages.
   - Text longer than the description limit shows an error and is not saved.
   - On a released (read‑only) revision the description in the header cannot be edited.
   - Typing in the header editor does not move the grid selection or trigger grid shortcuts.
   - Scroll a large sheet (virtualization): no overlapping or jumping rows. With images shown, the gallery is still at the bottom of the group.
   - Dark theme and compact density look correct.
   - Status bar counts and totals are unchanged.
