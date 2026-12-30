export const SHEET_TAB_COLORS = [
  { name: 'Red', value: '#dc2626' },
  { name: 'Orange', value: '#ea580c' },
  { name: 'Yellow', value: '#facc15' },
  { name: 'Green', value: '#16a34a' },
  { name: 'Teal', value: '#0d9488' },
  { name: 'Blue', value: '#2563eb' },
  { name: 'Purple', value: '#9333ea' },
  { name: 'Pink', value: '#db2777' },
]

export const isSheetTabColor = (color) => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)

export function sheetTabColorStyle(color) {
  if (!isSheetTabColor(color)) return undefined
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  return { '--sheet-tab-color': color, '--sheet-tab-ink': luminance > 0.179 ? '#000000' : '#ffffff' }
}
