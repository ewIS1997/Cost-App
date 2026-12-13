# Task: Cost Load — remove Override / Used Cost, and make the page look like Excel / Google Sheets

> **Who this is for:** an AI coding agent. Follow the phases **in order**. Do one phase, run its
> checks, and only then start the next phase. If a check fails and you cannot fix it in a few tries,
> **STOP and report** what failed (paste the error). Do not "fix" things by deleting tests or features
> that are not mentioned here.

---

## 0. What the user wants (summary)

1. **New Cost Load columns, in this exact order:**

   | Letter | Column | Key |
   |---|---|---|
   | A | BOQ Code | `boqCode` |
   | B | Resource | `resource` |
   | C | CQBI | `cqbi` |
   | D | Unit | `unit` |
   | E | CR | `cr` |
   | F | Rate | `rate` |
   | G | Cost | `cost` |
   | H | BOQ Qty | `boqQty` |
   | I | Total Cost | `totalCost` |
   | J | Remark (keeps its existing Show/Hide Remark button) | `remark` |

2. **Override and Used Cost are removed completely** from the app:
   - New formula everywhere: **Cost = CQBI × CR × Rate** and **Total Cost = Cost × BOQ Qty**.
   - No screen, export, import, report, summary or help text shows or uses Override / Used Cost any more.
   - ⚠️ Projects that had override values will show **different totals** after this change. That is expected and wanted.

3. **Cost Load page layout looks like Excel / Google Sheets.** Keep the **same colors** (theme
   variables) — change only layout, spacing, borders, alignment, sizes and the position of elements.

---

## 1. Rules — read before you start

1. **Keep the `override` KEY in stored data.** The stored row shape (`createBlankRow`, `validation.js`,
   `migrations.js`, `types.js`, assembly row validation, `numericExpressions.js`, `gridEdit.js`,
   JSON backups) must still contain `override` (value `null`). Deleting the key would break saved
   projects and old backups. "Removed completely" means: **nothing reads it, nothing shows it,
   nothing calculates with it, new data always stores `null`.**
2. **Do NOT delete or reorder entries in `COLUMN_DEFINITIONS`** (`src/domain/columns.js`). Its
   array **indexes** are saved in every worksheet (`columnWidths` has 12 entries, `sort.col` is an index)
   and are reused by `ReportsPage.jsx` and `ResourcesPage.jsx`. Instead you will mark two columns as
   `retired` (Phase 1).
3. **Do NOT touch the `override` entry in `summaryColumns` of `src/pages/ReportsPage.jsx`** (~line 50,
   label "Total Cost"). That page reuses the `override` *slot* for its own Total Cost filter. It has
   nothing to do with the Override input. The same is true for `override: row.totalCost` at ~lines 290,
   577, 613, 692, 941 of `ReportsPage.jsx` — **leave those alone**.
4. Do NOT change `DATABASE_SCHEMA_VERSION` and do NOT add a database migration.
5. Do NOT add new npm packages.
6. Keep the code style of each file (compact JSX, no semicolons where the file has none).
7. Colors: do **not** add new hard‑coded colors in Phase 5. Use existing CSS variables
   (`var(--line)`, `var(--page)`, `var(--surface)`, `var(--ink)`, `var(--muted)`, `var(--accent)`) or
   `color-mix(in srgb, var(--accent) 12%, transparent)`.

### How to run checks (use these after every phase)
```powershell
node --test src
```
(If that finds no tests on your Node version, run `node --test "src/**/*.test.js"`.)
```powershell
npm run lint
```
```powershell
npm run build
```
Manual check: `npm run dev`, open a project, go to **Cost Load**.

---

## Phase 1 — Cost Load shows the new columns (UI only)

### 1.1 `src/domain/columns.js`
Add a `retired` flag to the two definitions **without changing their position**:
- Change the array tuple format to accept an optional 6th value `retired`, e.g.
  `['override','Override',true,false,110,true]`, `['usedCost','Used Cost',false,true,125,true]`,
  and in the `.map(...)` add `retired: Boolean(retired)` to the frozen object.
- Add and export:
  ```js
  export const RETIRED_COLUMN_KEYS = Object.freeze(COLUMN_DEFINITIONS.filter(({retired}) => retired).map(({key}) => key))
  ```
- Do NOT change `COLUMN_KEYS`, `EDITABLE_COLUMN_KEYS` or `DEFAULT_COLUMN_WIDTHS` lengths.

### 1.2 `src/features/cost-grid/CostGrid.jsx`
1. In `visibleColumnDefinitions` (~line 261) also filter out retired columns:
   `.filter((column) => !column.retired && !sheet.data.hiddenColumnKeys.includes(column.key))`
2. In the `columns` memo right below it, give each visible column a **contiguous letter** based on its
   visible position (A, B, C … with no gaps):
   `.map((column, visibleIndex) => ({ ...column, letter: String.fromCharCode(65 + visibleIndex), size: … }))`
   Keep `column.index` unchanged — widths and sort still use the original index.
3. In the cell render (~line 1780) remove
   `{column.key === 'usedCost' && row.original.override !== null && <small> overridden</small>}`.
4. In `valueFor` (~line 41) remove `'usedCost'` and `'override'` from the key lists.
5. In `formulaValue` (~line 1532) remove `'override'` from `['cqbi', 'cr', 'rate', 'override', 'boqQty']`.

### 1.3 `src/pages/CostLoadPage.jsx` — clean old filter/sort on retired columns
A sheet may still have an active filter or a sort on Override / Used Cost that the user can no longer
see. Add a `useEffect` (with the other hooks, **before** any early `return`) that runs when
`sheet?.id` changes and, if needed, resets them once:
```js
useEffect(() => {
  if (!sheet || costReadOnly) return
  const retiredFilterActive = RETIRED_COLUMN_KEYS.some((key) => { const f = sheet.data.filters?.[key]; return f && (f.search || f.condition || f.selected !== null) })
  const retiredSort = sheet.data.sort && RETIRED_COLUMN_KEYS.includes(COLUMN_DEFINITIONS[sheet.data.sort.col]?.key)
  if (!retiredFilterActive && !retiredSort) return
  mutateSheet(sheet.id, (draft) => {
    for (const key of RETIRED_COLUMN_KEYS) draft.filters[key] = { ...DEFAULT_FILTER }
    if (retiredSort) draft.sort = null
  })
}, [sheet?.id]) // eslint-disable-line react-hooks/exhaustive-deps
```
Imports: `RETIRED_COLUMN_KEYS`, `COLUMN_DEFINITIONS` from `../domain/columns.js`, `DEFAULT_FILTER` from `../domain/constants.js`.

### 1.4 Status bar in `CostLoadPage.jsx`
Remove the `usedCost` variable (~line 168) and the whole "Used cost sum" `<span className="workbook-status-metric status-used-cost">…</span>` (~line 336).

### Phase 1 checks
- Run the checks. In Cost Load the header shows exactly: **A BOQ Code · B Resource · C CQBI · D Unit · E CR · F Rate · G Cost · H BOQ Qty · I Total Cost · J Remark**.
- The Name box shows the new letters (click the Total Cost cell of row 1 → `I1`).
- Column resize, filter and sort still work on every column. Hide/Show Remark still works.

---

## Phase 2 — New calculation (Total = Cost × Qty)

### 2.1 `src/domain/calculations.js`
- **Delete** `getUsedCost`.
- `getTotalCost`: use `getCost(row)` instead of `getUsedCost(row)`.
- `getRowDerivedValues`: return `{ cost, boqQty, totalCost }` (remove `usedCost`).

### 2.2 Fix every place that used `getUsedCost` or `derived.usedCost`
Run this search and fix **every** result (this list was correct when the task was written):
```powershell
git grep -n "getUsedCost\|usedCost" -- src ":!*.test.js"
```
| File | What to do |
|---|---|
| `src/features/upload-boq/boqPricing.js` (~lines 1, 53‑71) | import and use `getCost` instead of `getUsedCost` (rename the local `usedCosts` to `costs`) |
| `src/domain/projection.js` | line ~10: `if (['cost','totalCost'].includes(key)) return getRowDerivedValues(row)[key]` and add `if (key === 'usedCost') return null`. Line ~13 `isNumericFilterColumn`: **do not change** (Reports filters its Total Cost through the `override` slot, Rule 3). The `dependencies` object (~line 75): only remove `'override'` from the `totalCost` list; leave the other entries. |
| `src/features/cost-grid/clipboard.js` (~line 9) | `key === 'cost' \|\| key === 'totalCost'` |
| `src/domain/projectSummary.js` (~lines 38, 68) | `values.usedCost !== null` → `values.cost !== null` |
| `src/pages/ReportsPage.jsx` | handled in Phase 4 (detail report) |
| `src/features/import-export/*` | handled in Phase 4 |

`src/domain/columns.js` still contains the retired `usedCost` definition — that is correct, leave it.

### Phase 2 checks
- `node --test src`: some tests will now fail because they expect the old override behaviour.
  For each failing test: if it asserts that an override changes Used Cost / Total Cost, **update the
  expected numbers to Cost × Qty** (or remove only that assertion). Do not delete whole test files.
  Test files that mention override/usedCost are listed by: `git grep -l "override\|usedCost" -- "src/*.test.js"`.
- In the app: a row with CQBI 2, CR 1, Rate 10, BOQ Qty 3 → Cost 20, Total Cost 60.

---

## Phase 3 — Nothing else reads or writes `override`

Principle: the key stays in stored data (Rule 1) but is always `null` for new data and never read.

| File | Change |
|---|---|
| `src/domain/costSheet.js` ~63, `src/domain/worksheetRowContent.js` ~3, `src/domain/projectSummary.js` ~12, `src/features/cost-revisions/RevisionDetails.jsx` ~74 | remove `row.override` from the "has cost inputs / has content" checks |
| `src/domain/projectSummary.js` ~20‑91 | remove `overriddenCount`, `sheetOverriddenCount`, `unassignedOverriddenCount` and the `overriddenCount` property |
| `src/pages/SummaryPage.jsx` ~37‑41 | remove the `overridden` counter and change the text to "Review missing inputs." |
| `src/domain/costRevisions.js` ~78 | remove `'override'` from the compared `fields` |
| `src/database/repositories.js` ~582 | remove `\|\| row.override !== snapshot.override` |
| `src/features/cost-revisions/RevisionDetails.jsx` ~77 | remove the Override / Used Cost table cells (and their `<th>` headers in the same table) |
| `src/features/assemblies/AssemblyDialog.jsx` ~98, ~128 | remove the override text from the line summaries |
| `src/domain/assemblies.js` | keep `'override'` in `RESOURCE_FIELDS` (validation needs the key) but wherever rows are built/applied from an assembly, set `override: null` instead of copying the value |
| `src/features/cost-grid/CostGrid.jsx` ~223 | when copying a row, use `override: null` |
| `src/domain/demoData.js` ~61, ~87 | remove the `override: …` options from the demo lines (the `line()` helper keeps `override: options.override ?? null`) and adjust the remark text that talks about override |
| `src/pages/SettingsPage.jsx` ~182 (Quick help) | remove the "Used Cost = Override…" line; change Total Cost help to **"Total Cost = Cost × BOQ Qty"** |

**Leave as is:** `normalization.js` (`createBlankRow`), `validation.js`, `migrations.js`, `types.js`,
`numericExpressions.js`, `gridEdit.js`, `resourceScenarios.js`, `boqImportPlan.js`
(it already writes `override: null`), and every `override` in `saveCoordinator.js`
(those are a different thing: "sheet overrides" in the save queue).

### Phase 3 checks
Run the checks, update tests that asserted `overriddenCount` or override copying.
Then run:
```powershell
git grep -n -i "override" -- src ":!*.test.js"
```
Every remaining hit must be one of: the stored-shape files from "Leave as is", the retired column
definition in `columns.js`, `RETIRED_COLUMN_KEYS`, `projection.js` (`isNumericFilterColumn` and the `dependencies` object),
the ReportsPage `override` slot (Rule 3), `saveCoordinator.js`, the Excel files (Phase 4),
`resourceScenarios.js` / `resourceRename.js` / `ResourcesPage.jsx` (those are *scenario rate overrides*, a different feature), and `SettingsPage.jsx` theme text.

---

## Phase 4 — Reports detail and Excel files

### 4.1 `src/pages/ReportsPage.jsx` — detail report (NOT the summary report)
1. Lines ~36‑40: remove the Override and Used Cost entries (positions 8 and 9) from all four arrays:
   `defaultDetailWidths`, `detailMinWidths`, `detailLabels`, `detailColumnKeys`. They become 11 entries:
   `['Sheet','BOQ Code','Resource','CQBI','Unit','CR','Rate','Cost','BOQ Qty','Total Cost','Remark']`.
   (Saved widths of the old length fall back to defaults automatically — `readReportUi` already does that.)
2. Detail row `values` objects (~lines 599 and ~1138): remove `override:` and `usedCost:`.
3. ~line 885: `['cost', 'totalCost'].includes(column.key)`.
4. ~line 1143: remove `'override', 'usedCost'` from the number-cell key list, and change
   `detailWidths[12]` to `detailWidths[10]` (Remark is now index 10).
5. Detail export (~lines 938 and 944): remove `'Override', 'Used Cost'` from the header list and
   `row.override …` / `derived.usedCost …` from the row array so headers and values still line up.
6. **Do not** touch `summaryColumns` or any `override: row.totalCost` (Rule 3).

### 4.2 `src/features/import-export/reportExcelExport.js`
- `DETAIL_HEADERS` (~line 8): remove `'Override', 'Used Cost'`.
- Row array (~line 130): remove `row.override ?? null, derived.usedCost ?? null`.
- Check any column-width / number-format arrays in the same file that index detail columns and remove the same two positions.

### 4.3 `src/features/import-export/excelExchange.js` (Cost Load Excel export / import)
Read the whole file first. Export resource table:
- `RESOURCE_HEADERS = ['Resource Name', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'Total Cost']`
- `RESOURCE_COLUMN = { cqbi: 2, cr: 4, rate: 5, cost: 6, totalCost: 7, quantity: 8 }`
- Row array (~line 180): `[resource.resource ?? '', cqbi, resource.unit ?? '', cr, rate, null, null, boqQty]`
- Remove `RESOURCE_COLUMN.override` / `RESOURCE_COLUMN.usedCost` from the format/shade loops.
- Formulas (row `n`): Cost `F` = `IF(COUNT(Bn,Dn,En)=3,Bn*Dn*En,"")` (same as before);
  Total Cost `G` = `IF(AND(ISNUMBER(Fn),ISNUMBER(Hn)),Fn*Hn,"")`; delete the Used Cost formula.
- `totalPriceFormula`: sum column **G** instead of **I**.
- Fix `WIDTHS` and anything that hides/sets width on the quantity column so it now targets column 8 (H).
- Search the file for other hard-coded letters (`I`, `J`, `H`) belonging to the resource table and update them.

Import:
- Keep `override` in `HEADER_ALIASES` so old files with an "Override" column still import without error,
  but **ignore the value**: set `row.override = null` (~line 353) and remove `override` from the
  "row has data" check (~line 343).

### Phase 4 checks
- Run the checks; update `excelExchange.test.js` and `reportExcelExport.test.js` expectations to the new columns.
- Manual: Reports → Detail shows 11 columns, no Override/Used Cost. Export Cost Load to Excel, open the file:
  resource table columns are Resource Name, CQBI, Unit, CR, Rate, Cost, Total Cost, and the formulas give the same totals as the app.
  Import that file back → no error, same totals.

---

## Phase 5 — Excel / Google Sheets style layout for Cost Load

Goal: the page should feel like a spreadsheet app: full-width, flat, thin grid lines, compact
toolbar ("ribbon"), formula bar with `fx`, column letters, row numbers, **sheet tabs at the bottom**,
status bar at the very bottom. **Keep all existing colors.**

### 5.1 `src/pages/CostLoadPage.jsx` (JSX structure)
1. Root: `<div className="cost-workspace sheet-style">`.
2. Heading: keep `<header className="cost-page-heading">` but make it one compact line:
   `<h1>Cost Load</h1><p>…project · sheet…</p>` (no extra elements needed; CSS makes it compact).
3. Inside `.workbook-panel`, **move** `<div className="workbook-tab-strip"><SheetTabs /></div>`
   from above `<CostGrid …/>` to **below** it, right before `<footer className="workbook-status">`.
   Final order: `CostGrid` → tab strip → status footer.

### 5.2 `src/features/cost-grid/CostGrid.jsx` (small markup changes)
1. Formula bar (~line 1563): change the Name box label to
   `<label className="name-box"><span className="visually-hidden">Name box</span><input aria-label="Active cell address" … /></label>`
   and right after it add `<span className="formula-fx" aria-hidden="true">fx</span>`.
2. Column header (`<div className={`column-header…`}>` ~line 1576): add `is-active-column` when
   `columns[activeColumnIndex]?.key === column.key`.
3. Row gutter (`<span className="row-gutter"` ~line 1624): add class `is-active-row-gutter` when
   `virtualRow.index === activeRowIndex`.
4. Cell className (~line 1669): add `numeric-cell ` when
   `['cqbi','cr','rate','cost','boqQty','totalCost'].includes(column.key)`.
5. The top-left `<div className="grid-header-gutter">#</div>` → empty content (`''`) like Excel's corner box.

### 5.3 CSS — add ONE block at the **very end** of `src/styles/index.css`
Everything is scoped under `.cost-workspace.sheet-style` so no other page changes. Put it at the end
so it wins over the older rules. Start from this and adjust only spacing if something looks broken:
```css
/* ===== Cost Load: spreadsheet (Excel / Google Sheets) layout ===== */
.page-content:has(.cost-workspace.sheet-style) { padding: 6px 8px 8px; }
.cost-workspace.sheet-style { width: 100%; max-width: none; height: calc(100vh - 66px); gap: 0; grid-template-rows: auto auto minmax(0, 1fr); }
.cost-workspace.sheet-style .cost-page-heading { min-height: 0; justify-content: flex-start; gap: 12px; padding: 2px 4px 6px; }
.cost-workspace.sheet-style .cost-page-heading h1 { font-size: 16px; }
.cost-workspace.sheet-style .cost-page-heading p { margin: 0; color: var(--muted); font-size: 12px; }

/* Ribbon-like toolbar */
.cost-workspace.sheet-style .cost-toolbar { min-height: 40px; gap: 0; padding: 3px 4px; border: 1px solid var(--line); border-bottom: 0; border-radius: 0; box-shadow: none; overflow-x: auto; }
.cost-workspace.sheet-style .cost-toolbar-group { padding: 0 8px; border-left: 1px solid var(--line); }
.cost-workspace.sheet-style .cost-toolbar-group:first-child { border-left: 0; }
.cost-workspace.sheet-style .tool-button { min-height: 28px; padding: 0 8px; border-color: transparent; border-radius: 3px; box-shadow: none; font-size: 12px; }
.cost-workspace.sheet-style .tool-button:hover:not(:disabled) { border-color: var(--line); }
.cost-workspace.sheet-style .tool-button[aria-pressed="true"] { border-color: var(--line); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.cost-workspace.sheet-style .cost-toolbar-status { font-size: 10px; }

/* Workbook frame: flat, no rounded card */
.cost-workspace.sheet-style .workbook-panel { grid-template-rows: minmax(0, 1fr) 30px 24px; border-radius: 0; box-shadow: none; }
.cost-workspace.sheet-style .workbook-panel .grid-shell { grid-template-rows: 32px 34px minmax(0, 1fr) 0; }

/* Formula bar: [Name box] fx [value] */
.cost-workspace.sheet-style .formula-bar { gap: 0; padding: 0; border-bottom: 1px solid var(--line); }
.cost-workspace.sheet-style .formula-bar .name-box input { width: 84px; height: 31px; border: 0; border-right: 1px solid var(--line); border-radius: 0; text-align: left; padding: 0 8px; font-weight: 600; }
.cost-workspace.sheet-style .formula-fx { display: grid; width: 34px; height: 31px; place-items: center; border-right: 1px solid var(--line); color: var(--muted); font-style: italic; font-weight: 700; font-family: Georgia, serif; }
.cost-workspace.sheet-style .formula-bar > input,
.cost-workspace.sheet-style .formula-bar > textarea { height: 31px; border: 0; border-radius: 0; padding: 0 8px; }
.cost-workspace.sheet-style .formula-bar .grid-filter-summary { padding: 0 10px; white-space: nowrap; }

/* Column header: letter on top, name below, thin lines */
.cost-workspace.sheet-style .grid-header { height: 34px; border-bottom: 1px solid var(--line); }
.cost-workspace.sheet-style .grid-header > div { border-right: 1px solid var(--line); }
.cost-workspace.sheet-style .column-heading-text { justify-items: center; text-align: center; padding: 2px 4px; }
.cost-workspace.sheet-style .column-heading-text small { color: var(--muted); font-size: 10px; font-weight: 500; }
.cost-workspace.sheet-style .column-heading-text b { font-size: 11px; }
.cost-workspace.sheet-style .column-header.is-active-column { background: color-mix(in srgb, var(--accent) 14%, transparent); box-shadow: inset 0 -2px var(--accent); }

/* Cells: thin grid lines, compact padding, numbers right-aligned */
.cost-workspace.sheet-style .grid-row { border-bottom: 0; }
.cost-workspace.sheet-style .grid-row > span { padding: 3px 6px; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 12px; }
.cost-workspace.sheet-style .grid-row > span.numeric-cell { text-align: right; font-variant-numeric: tabular-nums; }
.cost-workspace.sheet-style .row-gutter { padding: 3px 4px; text-align: center; font-size: 11px; }
.cost-workspace.sheet-style .row-gutter.is-active-row-gutter { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--ink); font-weight: 700; box-shadow: inset -2px 0 var(--accent); }
.cost-workspace.sheet-style .grid-row .active-cell { outline: 2px solid var(--accent); outline-offset: -1px; }

/* Sheet tabs at the bottom, like Excel/Sheets */
.cost-workspace.sheet-style .workbook-tab-strip { border-top: 1px solid var(--line); }
.cost-workspace.sheet-style .workbook-panel .sheet-tabs { min-height: 30px; align-items: start; padding: 0 8px; border-bottom: 0; }
.cost-workspace.sheet-style .workbook-panel .sheet-tabs button { min-height: 26px; border: 1px solid transparent; border-top: 0; border-radius: 0 0 4px 4px; }
.cost-workspace.sheet-style .workbook-panel .sheet-tabs button[aria-selected="true"] { border-color: var(--line); box-shadow: 0 2px 0 var(--accent) inset; }

/* Status bar (Count / Sum / Average on the right, like Excel) */
.cost-workspace.sheet-style .workbook-status { min-height: 24px; font-size: 10px; }
```
Notes for this phase:
- If a selector does not exist in the markup (check with the browser dev tools), remove that CSS rule
  rather than inventing new markup.
- Check `.density-compact` and `.density-comfortable` (Settings → density) — rows must still respect
  them; if the padding override above breaks comfortable density, scope the padding rule with
  `:not(.density-comfortable *)` or simply remove `padding` from it.
- Check every theme: Light, Warm, Dark, Neon. Colors must look like before.
- The mobile media query rules for `.cost-workspace` still apply; make sure the page is usable at 768px width.

### Phase 5 checks
Run the checks, then in the browser verify:
- Page fills the window; no rounded card/shadow around the grid; toolbar is one compact row with separators.
- Formula bar shows `[I1] | fx | value`, and editing from the formula bar still works.
- Clicking a cell highlights its column letter header and its row number (like Excel).
- Numbers (CQBI, CR, Rate, Cost, BOQ Qty, Total Cost) are right-aligned; text is left-aligned.
- Sheet tabs are under the grid; adding/renaming/switching sheets still works.
- Status bar is at the bottom; selecting several numeric cells shows Count / Sum / Average.
- Keyboard navigation, drag-select, fill handle, copy/paste, column resize, filters, images, BOQ group colors, undo/redo all still work.
- Other pages (Reports, Resources, Summary, Original BOQ) look unchanged.

---

## Final checklist
- [ ] `node --test src` passes
- [ ] `npm run lint` passes
- [ ] `npm run build` passes
- [ ] Cost Load columns: BOQ Code, Resource, CQBI, Unit, CR, Rate, Cost, BOQ Qty, Total Cost (+ Remark toggle)
- [ ] Total Cost = CQBI × CR × Rate × BOQ Qty everywhere (Cost Load, Reports, Summary, Resources, priced BOQ export, Excel export)
- [ ] No Override / Used Cost visible anywhere in the UI, exports or help text
- [ ] Existing projects and old JSON backups still open/import without errors
- [ ] Spreadsheet-style layout, same colors, all themes OK
