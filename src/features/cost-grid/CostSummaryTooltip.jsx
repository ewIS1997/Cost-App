import { useLayoutEffect, useRef } from 'react'
import { usePricing } from '../pricing/pricingContext.js'
import { unitCostPerCqbi } from './boqUnitCostPerCqbi.js'

function place(pointer, size, limit) {
  const end = limit - size - 8
  return Math.max(8, pointer + 12 <= end ? pointer + 12 : Math.min(end, pointer - size - 12))
}

export function CostSummaryTooltip({ anchor, itemId, summary, cqbi, preferences }) {
  const ref = useRef(null)
  const price = usePricing()?.items.get(itemId)
  const formatter = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: preferences?.useGrouping ?? true,
  })
  const money = value => Number.isFinite(value) ? formatter.format(value) : '—'

  // Track the pointer without re-rendering the worksheet on every move.
  useLayoutEffect(() => {
    const node = ref.current
    let pointer = anchor
    const position = () => {
      const { width, height } = node.getBoundingClientRect()
      node.style.left = `${place(pointer.clientX, width, window.innerWidth)}px`
      node.style.top = `${place(pointer.clientY, height, window.innerHeight)}px`
    }
    const move = event => { pointer = event; position() }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(node)
    window.addEventListener('pointermove', move)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('resize', position)
    }
  }, [anchor])

  return <div className="boq-cost-summary-tooltip" ref={ref} role="tooltip">
    <div><strong>{summary.code}</strong><span>{preferences?.currencyLabel || 'SAR'}</span></div>
    <table>
      <thead><tr><th /><th scope="col">Cost</th><th scope="col">Selling Price</th></tr></thead>
      <tbody>
        <tr><th scope="row">Unit</th><td>{money(summary.unitCost)}</td><td>{money(price?.rate)}</td></tr>
        <tr><th scope="row">Unit / CQBI</th><td>{money(unitCostPerCqbi(summary.unitCost, cqbi))}</td><td>{money(unitCostPerCqbi(price?.rate, cqbi))}</td></tr>
      </tbody>
      <tfoot><tr><th scope="row">Total</th><td>{money(summary.totalCost)}</td><td>{money(price?.total)}</td></tr></tfoot>
    </table>
  </div>
}
