/** Resolve the inherited BOQ quantity represented by a set of resource rows.
 * The most frequent non-null value is the shared item quantity; ties use the
 * first value encountered so worksheet order remains deterministic.
 */
function getInheritedNumericValue(rows, key) {
  const counts = new Map()
  let firstValue = null
  for (const row of rows) {
    const value = row[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    if (!counts.has(value)) counts.set(value, 0)
    counts.set(value, counts.get(value) + 1)
    if (firstValue === null) firstValue = value
  }
  if (firstValue === null) return null
  let inherited = firstValue
  let maxCount = counts.get(firstValue)
  for (const [value, count] of counts) {
    if (count > maxCount) { inherited = value; maxCount = count }
  }
  return inherited
}

export function getInheritedBoqQuantity(rows) {
  return getInheritedNumericValue(rows, 'boqQty')
}

/** Resolve the most frequent non-null CQBI value; ties follow worksheet order. */
export function getInheritedCqbi(rows) {
  return getInheritedNumericValue(rows, 'cqbi')
}

/** Copy resource data while resolving normal quantities from the destination item. */
export function copyResourcesToBoq(sourceRows, destinationRows, destinationCode, createRowId, { preserveDestinationCqbi = false, destinationRowIds = [] } = {}) {
  const sourceQuantity = getInheritedBoqQuantity(sourceRows)
  const destinationQuantity = getInheritedBoqQuantity(destinationRows)
  const destinationCqbi = preserveDestinationCqbi ? getInheritedCqbi(destinationRows) : null
  return sourceRows.map((row, index) => {
    const copy = { ...row, id: destinationRowIds[index] ?? createRowId(), boqCode: destinationCode, override: null,
      ...(destinationRows[0]?.sourceItemId ? { sourceItemId: destinationRows[0].sourceItemId } : {}),
      ...(preserveDestinationCqbi ? { cqbi: destinationCqbi } : {}),
      boqQty: row.boqQty !== null && row.boqQty !== sourceQuantity ? row.boqQty : destinationQuantity }
    if (!destinationRows[0]?.sourceItemId) delete copy.sourceItemId
    if (copy.expressions) {
      copy.expressions = Object.fromEntries(Object.entries(copy.expressions).filter(([key]) => key !== 'override'))
      if (!Object.keys(copy.expressions).length) delete copy.expressions
    }
    return copy
  })
}

/** Plan a destination resource replacement while retaining imported item row identities. */
export function planResourceReplacement(sourceRows, destinationRows, destinationCode, createRowId, { preserveDestinationCqbi = false } = {}) {
  const rows = copyResourcesToBoq(sourceRows, destinationRows, destinationCode, createRowId, {
    preserveDestinationCqbi,
    destinationRowIds: destinationRows.map((row) => row.id),
  })
  const destinationItemId = destinationRows[0]?.sourceItemId
  const replacementRows = rows.map((row, index) => {
    const destinationRow = destinationRows[index]
    const replacement = { ...row, id: destinationRow?.id ?? row.id }
    if (destinationItemId) replacement.sourceItemId = destinationItemId
    else delete replacement.sourceItemId
    return replacement
  })
  return {
    rows: replacementRows,
    removedRowIds: destinationRows.slice(replacementRows.length).map((row) => row.id),
  }
}
