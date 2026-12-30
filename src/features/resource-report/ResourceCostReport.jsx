import { useRef, useState } from 'react'
import { Bar } from 'react-chartjs-2'
import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from 'chart.js'
import { hasPositiveCategoryChart, reportCost, reportDateLabel, reportNumber, reportRate, reportShare } from './resourceReportFormat.js'

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip)

const CATEGORY_COLORS = ['#94a3b8', '#327f90', '#379974', '#5373b5', '#ad8265', '#8864a8', '#b28c3e', '#5799a4']

export function ResourceCostReport({ report, projectName, reportDate, preferences, onClose }) {
  const chartRef = useRef(null)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const showChart = hasPositiveCategoryChart(report)
  const flaggedRows = report.rows.filter(({ issues }) => issues.length > 0)

  const download = async () => {
    if (exporting) return
    setExporting(true)
    setError('')
    try {
      const { exportResourceCostPdf } = await import('./exportResourceCostPdf.js')
       await exportResourceCostPdf({ report, projectName, reportDate, preferences, chartImage: showChart && report.categories.length <= 8 ? chartRef.current?.toBase64Image('image/png', 1) : null })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create the PDF report.')
    } finally {
      setExporting(false)
    }
  }

  return <div className="resource-cost-report">
    <div className="resource-report-actions">
      <button type="button" className="secondary-button" onClick={onClose}>Back to Resources</button>
      <button type="button" className="primary-button" onClick={() => void download()} disabled={exporting}>{exporting ? 'Creating PDF…' : 'Download PDF'}</button>
    </div>
    {error && <p className="resource-report-error" role="alert">{error}</p>}
    <article className="resource-report-paper" aria-labelledby="resource-report-title">
      <header className="resource-report-heading">
        <div><p className="resource-report-kicker">PROJECT ESTIMATE</p><h1 id="resource-report-title">Resource Cost Report</h1><p>{projectName} · Live project resources · All Cost Load sheets</p></div>
        <time dateTime={reportDate.slice(0, 10)}>{reportDateLabel(reportDate)}</time>
      </header>

      <section className="resource-report-metrics" aria-label="Resource cost summary">
        <div><span>Known resource cost</span><strong>{reportCost(report.knownCost, preferences)}</strong></div>
        <div><span>Total resources</span><strong>{report.resourceCount.toLocaleString()}</strong></div>
        <div><span>Needs review</span><strong>{report.needsReviewCount.toLocaleString()}</strong></div>
      </section>

      <section className="resource-report-section" aria-labelledby="resource-report-category-title">
        <div className="resource-report-section-heading"><h2 id="resource-report-category-title">Cost by category</h2><p>Known costs only</p></div>
        <div className="resource-report-category-layout">
           {showChart ? <div className="resource-report-chart" style={{ height: `${Math.max(245, report.categories.length * 34 + 35)}px` }}><Bar ref={chartRef} aria-label="Known resource cost by category" role="img" data={{ labels: report.categories.map(({ label }) => label), datasets: [{ data: report.categories.map(({ knownCost }) => knownCost), backgroundColor: report.categories.map((_, index) => CATEGORY_COLORS[index % CATEGORY_COLORS.length]), borderRadius: 5, barThickness: 22 }] }} options={{ indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (item) => reportCost(item.parsed.x, preferences) } } }, scales: { x: { beginAtZero: true, grid: { color: '#e7ecf0' }, ticks: { color: '#53616d' } }, y: { grid: { display: false }, ticks: { color: '#273947' } } } }} /></div>
            : <p className="resource-report-chart-note">A proportional chart is unavailable for zero or negative category costs. Amounts are listed alongside.</p>}
          <table className="resource-report-category-table"><thead><tr><th scope="col">Category</th><th scope="col">Resources</th><th scope="col">Known cost</th></tr></thead><tbody>{report.categories.map((category) => <tr key={category.value}><th scope="row">{category.label}</th><td>{category.count.toLocaleString()}</td><td>{reportCost(category.knownCost, preferences)}</td></tr>)}</tbody></table>
        </div>
      </section>

      <section className="resource-report-section" aria-labelledby="resource-report-attention-title">
        <div className="resource-report-section-heading"><h2 id="resource-report-attention-title">Needs attention</h2><p>{flaggedRows.length} resource{flaggedRows.length === 1 ? '' : 's'}</p></div>
        {flaggedRows.length ? <ul className="resource-report-issues">{flaggedRows.map((row) => <li key={row.key}><strong>{row.name}{row.unit ? ` · ${row.unit}` : ''}</strong><span>{row.issues.join(' · ')}</span></li>)}</ul> : <p className="resource-report-clear">No resources need review.</p>}
      </section>

      <section className="resource-report-section" aria-labelledby="resource-report-detail-title">
        <div className="resource-report-section-heading"><h2 id="resource-report-detail-title">All resources</h2><p>Highest known cost first</p></div>
        {report.rows.length ? <div className="resource-report-table-scroll"><table className="resource-report-detail-table"><thead><tr><th scope="col">Resource</th><th scope="col">Category</th><th scope="col">Unit</th><th scope="col">Total quantity</th><th scope="col">Rate</th><th scope="col">Known cost</th><th scope="col">Cost share</th><th scope="col">Issues</th></tr></thead><tbody>{report.rows.map((row) => <tr key={row.key}><th scope="row">{row.name}</th><td>{row.categoryLabel}</td><td>{row.unit || '—'}</td><td>{reportNumber(row.quantity, preferences?.quantityDecimals, preferences)}{row.incompleteQuantityLines ? ' *' : ''}</td><td>{reportRate(row, preferences)}</td><td>{reportCost(row.totalCost, preferences)}{row.incompleteCostLines ? ' *' : ''}</td><td>{reportShare(row.costShare, preferences)}</td><td>{row.issues.join(', ') || '—'}</td></tr>)}</tbody></table></div> : <p className="resource-report-clear">No resources in this project yet.</p>}
      </section>
      <footer className="resource-report-footnote">* Partial value. Known costs exclude lines without a calculable cost. Review flagged resources before using this as a final estimate.</footer>
    </article>
  </div>
}
