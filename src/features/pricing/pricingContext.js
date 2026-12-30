import { createContext, useContext } from 'react'

export const PricingContext = createContext(null)
export const usePricing = () => useContext(PricingContext)
const formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const moneyText = value => Number.isFinite(value) ? formatter.format(value) : '—'
