/**
 * Brief 139: reading a pasted table of monthly change factors (typed, or copied from a spreadsheet of a named source
 * such as UKCP18). One row a month, a header naming the columns; a blank cell is "not stated" (the variable is kept
 * as in the file, and the morph's notes say so). Nothing is filled in, and no change factors ship with NZA Sim.
 */
import type { ChangeFactors, MonthFactors } from '../../thermal/engine/morph'

export const FACTOR_COLUMNS: { key: keyof MonthFactors; what: string }[] = [
  { key: 'dt_mean_k', what: 'mean dry bulb change, K (required)' },
  { key: 'dt_max_k', what: 'change in mean daily maximum, K' },
  { key: 'dt_min_k', what: 'change in mean daily minimum, K' },
  { key: 'rh_points', what: 'relative humidity change, % points' },
  { key: 'solar_pct', what: 'solar radiation change, %' },
  { key: 'solar_wm2', what: 'or solar change, W/m² of mean global horizontal' },
  { key: 'wind_pct', what: 'wind speed change, %' },
  { key: 'cloud_points', what: 'total cloud change, % points' },
  { key: 'pressure_hpa', what: 'pressure change, hPa' },
]
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** The table's months, January first; throws with the line and column of what it cannot read. */
export function parseFactorTable(text: string): MonthFactors[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  if (lines.length < 2) throw new Error('paste a header line and twelve month lines')
  const split = (l: string) => l.split(/\t|,/).map((c) => c.trim())
  const head = split(lines[0]).map((h) => h.toLowerCase())
  if (head[0] !== 'month') throw new Error('the first column of the header must be "month"')
  const keys = head.slice(1).map((h, j) => {
    const c = FACTOR_COLUMNS.find((c) => c.key === h)
    if (!c) throw new Error(`header column ${j + 2} "${h}" is not one of: ${FACTOR_COLUMNS.map((c) => c.key).join(', ')}`)
    return c.key
  })
  if (!keys.includes('dt_mean_k')) throw new Error('the header needs a dt_mean_k column')
  const months: (MonthFactors | null)[] = Array(12).fill(null)
  lines.slice(1).forEach((l, r) => {
    const cells = split(l)
    const mk = cells[0].toLowerCase()
    const mi = /^\d+$/.test(mk) ? Number(mk) - 1 : MONTHS.indexOf(mk.slice(0, 3))
    if (mi < 0 || mi > 11) throw new Error(`line ${r + 2}: "${cells[0]}" is not a month`)
    if (months[mi]) throw new Error(`line ${r + 2}: ${MONTHS[mi]} is given twice`)
    const m: Record<string, number | null> = {}
    keys.forEach((k, j) => {
      const c = cells[j + 1] ?? ''
      if (c === '') { m[k] = null; return }
      const v = Number(c.replace(/^\+/, ''))
      if (!Number.isFinite(v)) throw new Error(`line ${r + 2}, ${k}: "${c}" is not a number`)
      m[k] = v
    })
    months[mi] = m as unknown as MonthFactors
  })
  const missing = months.map((m, i) => (m ? null : MONTHS[i])).filter(Boolean)
  if (missing.length) throw new Error(`no line for ${missing.join(', ')}: all twelve months are needed`)
  return months as MonthFactors[]
}

/** The factors as one object, ready for morphing (morph.ts checkFactors then refuses anything else, by path). */
export function changeFactors(source: string, scenario: string, period: string, table: string): ChangeFactors {
  return { source, scenario, period, months: parseFactorTable(table) }
}
