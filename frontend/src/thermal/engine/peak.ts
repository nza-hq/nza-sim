/**
 * Brief 131 Part 3: peak demand. The building's highest hour of electricity and of gas, over the year and in each
 * calendar month, with the hour it falls in and each end use's draw in that hour (Rule 9: the end-use lines sum to the
 * peak). With PV, the grid import peak too (electricity less the PV used on site that hour).
 *
 * Resolution, stated with every figure: the hourly mean (the systems engine's hourly energy, kWh in the hour = mean kW).
 * A peak inside an hour (a compressor or kettle starting, a morning warm-up's first minutes) is higher and is not resolved.
 * Ties go to the earliest hour.
 */
import type { EndUse, Fuel } from './systems'
import type { Weather } from './types'

export const PEAK_RESOLUTION = 'hourly mean (kWh in the hour); peaks within an hour are not resolved'

export interface EndUseHourly { end_use: EndUse; fuel: Fuel; w: Float64Array }

export interface PeakHour {
  kw: number
  /** Index into the weather year's hours. */
  hour_index: number
  month: number
  day: number
  /** The EPW hour, 1–24 (1 = 00:00 to 01:00). */
  hour: number
  /** Each end use's draw that hour, kW (they sum to `kw`); for the grid import peak, PV used on site is a negative line. */
  lines: { what: EndUse | 'pv_self_consumed'; kw: number }[]
}

export interface PeakSet {
  what: 'electricity' | 'gas' | 'grid_import'
  year: PeakHour
  /** The highest hour in each calendar month, January first; null for a month with no use. */
  months: (PeakHour | null)[]
}

export interface PeakResults {
  resolution: string
  electricity: PeakSet | null
  gas: PeakSet | null
  /** Only with PV: electricity drawn from the grid. */
  grid_import: PeakSet | null
}

function peakOf(what: PeakSet['what'], lines: { what: PeakHour['lines'][number]['what']; w: ArrayLike<number> }[], hours: Weather['hours']): PeakSet | null {
  const H = hours.count
  if (!lines.length) return null
  const total = new Float64Array(H)
  for (const l of lines) for (let h = 0; h < H; h++) total[h] += l.w[h]
  const at = (h: number): PeakHour => ({
    kw: total[h] / 1000, hour_index: h, month: hours.month[h], day: hours.day[h], hour: hours.hour[h],
    lines: lines.map((l) => ({ what: l.what, kw: l.w[h] / 1000 })).filter((l) => l.kw !== 0),
  })
  let best = -1
  const mBest = new Array<number>(12).fill(-1)
  for (let h = 0; h < H; h++) {
    if (!(total[h] > 0)) continue
    if (best < 0 || total[h] > total[best]) best = h
    const m = hours.month[h] - 1
    if (mBest[m] < 0 || total[h] > total[mBest[m]]) mBest[m] = h
  }
  if (best < 0) return null
  return { what, year: at(best), months: mBest.map((h) => (h < 0 ? null : at(h))) }
}

/**
 * `lines`: the systems engine's hourly draws by end use and fuel (accounts.ts hourlyEndUseLines). `pvSelfW`: PV used on
 * site each hour, W, or null without PV.
 */
export function runPeaks(lines: readonly EndUseHourly[], hours: Weather['hours'], pvSelfW: Float64Array | null): PeakResults {
  const of = (fuel: Fuel) => lines.filter((l) => l.fuel === fuel).map((l) => ({ what: l.end_use as PeakHour['lines'][number]['what'], w: l.w }))
  const elec = of('electricity')
  const neg = pvSelfW ? Float64Array.from(pvSelfW, (v) => -v) : null
  return {
    resolution: PEAK_RESOLUTION,
    electricity: peakOf('electricity', elec, hours),
    gas: peakOf('gas', of('gas'), hours),
    grid_import: neg ? peakOf('grid_import', [...elec, { what: 'pv_self_consumed', w: neg }], hours) : null,
  }
}
