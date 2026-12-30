# Resources Pricing & BOQ Selling Prices — Implementation Plan

**Goal:** Calculate each bill of quantities (BOQ) selling rate from its allocated resources. Preserve original estimating costs and show the sum of final BOQ amounts as the **Total Project Price**.

## 1. Application and Resources headers

The main application header shows **TOTAL PROJECT PRICE** as its only financial indicator. Display the amount prominently on the right, with thousands separators and two decimals. It covers the entire current project on every page, regardless of filters or selection.

At the top of Resources, add **Resources Pricing Factors**. Show four editable percentage fields with the corresponding calculated project amounts underneath:

| Field | Amount shown below the field |
| --- | --- |
| Wastage (%) | Wastage on eligible resources |
| Head Office / Overhead (%) | Overhead on internal costs including applicable wastage |
| Profit Margin (%) | Internal profit before BOQ rounding |
| External Works Profit Margin (%) | External profit before BOQ rounding |

Save settings per project. Default missing values to 0.00% for new and existing projects. Accept decimal percentages, reject negatives, and require both margins to be below 100%. Recalculate on valid edits without a Calculate button.

## 2. Cost Load: project-wide External Works

- Add **Mark as External Works** to the resource right-click menu. For external resources show **Revert to Standard Resource** instead.
- Store the designation by project and stable resource ID. Apply it to all existing and future allocations of that resource within the current project only.
- Show an `EXT` badge, subtle highlight and External Works tooltip. No permanent checkbox column is needed.
- External status takes priority over category. Preserve the underlying category so reverting immediately restores its normal rules.
- Use one independent external margin for all subcontractor resources in the project.

## 3. Shared pricing engine

Use one calculation engine across Resources, Cost Load, BOQ, the breakdown and the application header. Identify Fabrication and Installation by existing category identifiers where available. Apply exactly one rule to each allocation, in priority order:

| Priority | Resource | Wastage | Overhead | Margin |
| --- | --- | --- | --- | --- |
| 1 | External Works, any category | No | No | External |
| 2 | Internal Fabrication or Installation | No | Yes | Standard |
| 3 | All other internal resources, including materials and accessories | Yes | Yes | Standard |

Let `C` be the total allocated quantity for the BOQ item multiplied by original unit cost. Convert percentages to fractions: `W` = wastage, `H` = overhead, `P` = standard margin, `E` = external margin. Use true profit margin on selling price, including overhead in the internal cost base.

```text
Standard selling price                  = C × (1 + W) × (1 + H) / (1 − P)
Fabrication or Installation price       = C × (1 + H) / (1 − P)
External Works price                    = C / (1 − E)

Wastage amount = C × W if eligible, otherwise 0
Overhead amount = (C + wastage amount) × H for internal works, otherwise 0
Cost before profit = C + wastage amount + overhead amount
Calculated profit = selling price − cost before profit
```

Keep full decimal precision through allocation calculations. Apply quantities and factors only once. Never replace the original resource cost with a calculated selling price.

## 4. BOQ rates and project total

Show unit cost and total cost alongside **Unit Selling Price** and **Total Selling Price**. Both selling fields are automatic and read-only. Users adjust costs, quantities and pricing factors rather than overriding rates.

For each priced BOQ item with positive quantity `Q`:

```text
Calculated item price = sum of allocated resource selling prices
Unit selling price    = ROUND(calculated item price / Q, 2)
Final item total      = ROUND(unit selling price × Q, 2)
Rounding adjustment   = final item total − calculated item price
Estimated profit      = final item total − sum of costs before profit
Effective margin      = estimated profit / final item total × 100%
Total project price   = sum of final item totals across the project
```

Use consistent financial rounding. Count each priced item once, excluding duplicate parent and subtotal amounts. Flag zero-quantity items with allocations and unallocated costs for reconciliation. Guard against division by zero, including when displaying the effective margin.

Refresh affected items and the project total after cost, quantity, factor, category or external-status changes, and after adding or removing allocations or BOQ items.

## 5. BOQ selling price breakdown

Add **View Selling Price Breakdown** to the BOQ item right-click menu. The read-only popup shows:

- Item number, description, quantity and unit.
- Direct costs grouped by standard materials and other resources, Fabrication, Installation and External Works, plus total direct cost.
- Wastage, overhead, internal profit and external profit with rates and amounts.
- Rounding adjustment, final selling unit rate, final item total, estimated profit and effective margin.

## 6. Worked acceptance example

**CW-01 — Aluminium Curtain Wall, 100 m².** Wastage 5%, overhead 10%, standard margin 15%, external margin 8%. Amounts below are displayed to two decimals; calculations use unrounded values.

| Allocation | Direct cost | Wastage | Overhead | Profit | Selling price |
| --- | ---: | ---: | ---: | ---: | ---: |
| Aluminium | 15,000.00 | 750.00 | 1,575.00 | 3,057.35 | 20,382.35 |
| Glass | 12,000.00 | 600.00 | 1,260.00 | 2,445.88 | 16,305.88 |
| Accessories | 4,000.00 | 200.00 | 420.00 | 815.29 | 5,435.29 |
| Fabrication | 5,000.00 | 0.00 | 500.00 | 970.59 | 6,470.59 |
| Installation | 6,000.00 | 0.00 | 600.00 | 1,164.71 | 7,764.71 |
| Steel Structure (EXT) | 10,000.00 | 0.00 | 0.00 | 869.57 | 10,869.57 |
| **Total** | **52,000.00** | **1,550.00** | **4,355.00** | **9,323.39** | **67,228.39** |

The rounded unit rate is **672.28/m²**. Multiplying by 100 gives a final BOQ amount of **67,228.00**. The rounding adjustment is **−0.39**, leaving **9,323.00** estimated profit and a **13.87%** effective margin. If this is the only priced item, the application header must show **67,228.00**.

## 7. Implementation sequence

1. Review the current resource IDs, categories, allocation quantity conventions, BOQ hierarchy, project storage and UI update paths.
2. Add project settings and external resource classification with backward-compatible defaults.
3. Implement the shared calculations, decimal rounding and reconciliation checks.
4. Add Resources header controls and Cost Load right-click actions and badges.
5. Connect read-only BOQ selling fields and the pricing breakdown.
6. Connect the main header and automatic updates across project pages.
7. Verify the acceptance checks below.

## 8. Acceptance checks

- [ ] Reproduce the worked example, including the rounded tender amount and profit.
- [ ] Verify zero factors, decimal percentages, invalid margins and zero quantities.
- [ ] Confirm that marking and reverting a resource updates every occurrence, including future allocations, without affecting other projects.
- [ ] Confirm that external classification overrides Fabrication and Installation exemptions and restores their normal rules on revert.
- [ ] Check that editing any input updates affected BOQ items and the header without a refresh.
- [ ] Verify that filters, parent rows and subtotals do not alter or duplicate the project total.
- [ ] Reopen new and existing projects to confirm settings, classifications and original costs persist correctly.

**Outside scope:** manual selling-rate overrides, extra main-header financial indicators, tender discounts and contingency allowances.
