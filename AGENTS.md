# BOQ Cost Load

## Run and verify (PowerShell, repo root)

- Node 24 satisfies the locked Vite, ESLint and jsdom engine ranges. Use `npm.cmd ci` for a clean install and `npm.cmd run dev` for Vite.
- Tests use Node's built-in runner; there is no `npm test` script. Full suite: `node --test --test-reporter=tap`. Focused example: `node --test --test-name-pattern="bulk PP" src/features/cost-grid/executeResourceReplacement.test.js`.
- IndexedDB tests import `fake-indexeddb/auto` before the database or workspace store. See `src/stores/workspaceStore.test.js` for database reset and save flushing.
- Lint errors: `npm.cmd run lint -- --quiet`. Build: `npm.cmd run build`. The deliverable is a single offline `dist/index.html`; smoke-test it directly via `file://`. Keep assets bundled and preserve `HashRouter` in `src/app/App.jsx`.

## Worksheet and pricing invariants

- `src/stores/workspaceStore.js` owns worksheet history and schedules saves through `src/database/repositories.js`. Use one `mutateSheet` per undoable batch. For row replacement, pass a deletion intent and removed IDs; see `src/features/cost-grid/executeResourceReplacement.js` for the flush/recheck/save sequence.
- User filters and sorts go through `changeCostView` so Undo follows edit order. `updateSheetView` bypasses history. Column filters and sort persist; category views and captured visible row IDs are session-only.
- `CostGrid` remounts on sheet switches. Keep cross-sheet state in the workspace store. Resolve selection by row ID, not rendered DOM rows: the grid is virtualized.
- Keep retired `override` and `usedCost` slots in `src/domain/columns.js`; saved sort and width indices include them. Visible column positions differ from stored indices.
- BOQ codes are not globally unique. Use `pricingItemId(sheetId, row)` for pricing and preserve imported `sourceItemId` links when replacing resources.
- Use `calculateProjectPricing` in `src/domain/resourcePricing.js` for commercial totals. Round selling unit rates before multiplying by quantity, then sum rounded BOQ totals. The live Cost Sheet uses `commercialCostSheet`, not the standalone legacy `calculateCostSheet`.
- Dexie upgrades (`src/database/database.js`) and backup imports (`migrateBackup` in `src/database/migrations.js`) are separate paths. Check both plus `DATABASE_SCHEMA_VERSION` in `src/domain/constants.js` when changing stored data.
