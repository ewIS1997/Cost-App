export function ScenarioDecisionHistory({ records, shownCost }) {
  return <details className="scenario-decision-history"><summary>Decision history <span>Local decision notes—not a permanent audit trail</span></summary>
    {records.length ? <ol>{records.map((record) => <li key={record.id}><strong>{record.scenarioName}</strong><time dateTime={record.appliedAt}>{new Date(record.appliedAt).toLocaleString()}</time><p>{record.reason}</p><p>{record.resourceCount} resources · {record.rowCount} rows · {record.sheetCount} worksheets · comparable change {shownCost(record.comparableImpact)}</p>{record.incompleteRows > 0 && <small>{record.incompleteRows} incomplete row(s) in preview</small>}{record.quoteAcknowledged && <small>Expired quote acknowledged</small>}</li>)}</ol> : <p>No local decisions recorded yet.</p>}
  </details>
}
