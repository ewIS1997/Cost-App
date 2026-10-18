import { findScenarioPreview, rankScenarioCostDrivers } from '../../domain/resourceScenarios.js'

export function ScenarioComparison({ scenarios, selectedIds, previews, activeScenarioId, onToggle, shownCost, shownRate }) {
  const selected = scenarios.filter((scenario) => selectedIds.includes(scenario.id)).slice(0, 3)
  const livePreview = previews.find((entry) => entry.live)?.live
  const activePreview = findScenarioPreview(previews, activeScenarioId)?.preview
  const drivers = activePreview ? rankScenarioCostDrivers(activePreview) : []
  return <div className="scenario-comparison">
    <fieldset><legend>Compare up to 3 scenarios</legend>{scenarios.map((scenario) => <label key={scenario.id}><input type="checkbox" checked={selectedIds.includes(scenario.id)} disabled={!selectedIds.includes(scenario.id) && selectedIds.length >= 3} onChange={() => onToggle(scenario.id)} />{scenario.name}</label>)}</fieldset>
    {selected.length > 0 && <div className="scenario-comparison-scroll"><table><thead><tr><th scope="col">Measure</th><th scope="col">Live</th>{selected.map((scenario) => <th scope="col" key={scenario.id}>{scenario.name}</th>)}</tr></thead><tbody>
      {[
        ['Current known-cost subtotal', (preview) => shownCost(preview.currentKnownCost)],
        ['Projected known-cost subtotal', (preview) => shownCost(preview.projectedKnownCost)],
        ['Comparable cost change', (preview) => shownCost(preview.comparableImpact)],
        ['Newly priced cost', (preview) => `${shownCost(preview.newlyPricedCost)} (${preview.items.reduce((count, item) => count + item.newlyPricedRows, 0)} rows)`],
        ['Incomplete rows', (preview) => `${preview.incompleteRows} / ${preview.projectRows}`],
        ['Changed resources', (preview) => preview.items.filter((item) => item.snapshots.some((snapshot) => snapshot.rate !== item.rate || (snapshot.rateExpression ?? null) !== item.expression)).length],
        ['Planning subtotal (known costs)', (preview, entry) => entry?.planning?.error ? 'Invalid assumptions' : shownCost(entry?.planning?.planningSubtotal ?? preview.projectedKnownCost)],
      ].map(([label, format]) => <tr key={label}><th scope="row">{label}</th><td>{livePreview ? format(livePreview, null) : '—'}</td>{selected.map((scenario) => { const entry = findScenarioPreview(previews, scenario.id); return <td key={scenario.id}>{entry ? format(entry.preview, entry) : '—'}</td> })}</tr>)}
    </tbody></table></div>}
    {drivers.length > 0 && <div className="scenario-driver-list"><h4>Largest cost drivers · {scenarios.find((scenario) => scenario.id === activeScenarioId)?.name}</h4><div className="scenario-comparison-scroll"><table><thead><tr><th scope="col">Resource</th><th scope="col">Current rate</th><th scope="col">Scenario rate</th><th scope="col">Comparable impact</th><th scope="col">Rows</th></tr></thead><tbody>{drivers.map((item) => <tr key={item.key}><th scope="row">{item.name}{item.unit ? ` · ${item.unit}` : ''}</th><td>{item.currentRates.length === 1 ? shownRate(item.currentRates[0]) : item.currentRates.length ? 'Multiple rates' : '—'}</td><td>{shownRate(item.rate)}</td><td>{item.comparableRows ? shownCost(item.impact) : item.newlyPricedRows ? `Newly priced · ${shownCost(item.newlyPricedCost)}` : 'Impact unavailable'}</td><td>{item.rowCount}{item.incompleteRows ? ` · ${item.incompleteRows} incomplete` : ''}</td></tr>)}</tbody></table></div></div>}
  </div>
}
