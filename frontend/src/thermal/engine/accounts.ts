/**
 * Brief 131 Part 3: the building's energy accounts after the systems engine: solar PV, peak demand, carbon and running
 * cost. Reads `runSystems`' own result (its groups' and ungrouped entries' hourly draws) and never rewrites it.
 *
 * Order: PV (pv.ts) → each hour, PV used on site = min(PV AC, the building's electricity), exported = the rest → peaks
 * (peak.ts, always, needing no inputs) → carbon and cost (carbon.ts), each only when the document states it. A PV block
 * that is refused holds carbon and cost back too (their totals would leave PV out), and says so.
 */
import type { EnergyInputs } from '../schema/energy'
import { runCarbon, runCost, type AccountMissing, type CarbonResults, type CostResults, type PvSplit } from './carbon'
import { runPeaks, type EndUseHourly, type PeakResults } from './peak'
import { runPv, type PvResults } from './pv'
import type { SolarOptions } from './solar'
import { groupDrawsByEndUse, ServedError, type SystemsResults } from './systems'
import type { Weather } from './types'

/**
 * The systems engine's hourly draws grouped as its end-use lines are (systems.ts, Totals): groups by service and fuel,
 * the rest as electricity, in `end_uses` order; each line sums to its `end_uses` kWh (Rule 9, Rule 11). Not a second calculation.
 */
export function hourlyEndUseLines(s: SystemsResults): EndUseHourly[] {
  const H = s.electricity_w.length
  const m = new Map<string, EndUseHourly>()
  const at = (end_use: EndUseHourly['end_use'], fuel: EndUseHourly['fuel']) => { const k = `${end_use}|${fuel}`; let l = m.get(k); if (!l) { l = { end_use, fuel, w: new Float64Array(H) }; m.set(k, l) } return l.w }
  // Brief 135 (#99 M6, carried here at integration): a group's latent draw on its own line, through the engine's one split.
  for (const g of s.groups) for (const d of groupDrawsByEndUse(g)) { const w = at(d.end_use, g.fuel); for (let h = 0; h < H; h++) w[h] += d.w[h] }
  for (const u of s.ungrouped) { const w = at(u.end_use, 'electricity'); for (let h = 0; h < H; h++) w[h] += u.w[h] }
  // Brief 132 (#91, carried here at integration): each store and pipe run's fuel, in its system's fuel, as its own line.
  for (const l of s.losses) { const w = at(l.end_use, l.fuel); for (let h = 0; h < H; h++) w[h] += l.fuel_w[h] }
  const order = s.end_uses.map((l) => `${l.end_use}|${l.fuel}`)
  // Integration (Rule 9, integrand against display): every end-use line with energy has its hourly line here, summing to
  // it, so carbon, cost and the peaks see every term. A line the regrouping misses is a fault in the tool, never dropped.
  for (const l of s.end_uses) {
    if (!(l.kwh > 0)) continue
    const w = m.get(`${l.end_use}|${l.fuel}`)
    let k = 0
    if (w) for (let h = 0; h < H; h++) k += w.w[h]
    k /= 1000
    if (Math.abs(k - l.kwh) > 1e-6 * Math.max(1, l.kwh)) throw new ServedError(`the hourly ${l.end_use} (${l.fuel}) lines sum to ${k} kWh, but its end-use line is ${l.kwh} kWh`)
  }
  return [...m.entries()].filter(([k, l]) => order.includes(k) && l.w.some((v) => v > 0)).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([, l]) => l)
}

type Part<T> = { ok: true; value: T } | { ok: false; missing: AccountMissing[] } | null

export interface PvUse {
  /** PV used in the building, and exported, kWh a year (they sum to the arrays' AC). */
  self_kwh: number
  export_kwh: number
  /** Grid electricity after PV, kWh a year: the building's electricity less PV used on site. */
  grid_import_kwh: number
  self_w: Float64Array
  export_w: Float64Array
}

export interface EnergyAccounts {
  peaks: PeakResults
  /** Null: the document states no PV (or no arrays). */
  pv: Part<PvResults & { use: PvUse }>
  carbon: Part<CarbonResults>
  cost: Part<CostResults>
}

/** `obstructed`: the document states obstructions (Brief 136); the arrays have no place on the site, so they are not shaded (said). */
export function runEnergyAccounts(energy: EnergyInputs | undefined, s: SystemsResults, weather: Weather, solar: SolarOptions, obstructed = false): EnergyAccounts {
  const hours = weather.hours
  const H = hours.count
  const lines = hourlyEndUseLines(s)
  let pv: EnergyAccounts['pv'] = null
  let split: PvSplit | null = null
  if (energy?.pv && energy.pv.arrays.length) {
    const r = runPv(energy.pv.arrays, weather, solar)
    if (!r.ok) pv = r
    else {
      // Integration (Briefs 131 × 136): an array has no position on the site, so the stated obstructions cannot shade it.
      if (obstructed) r.pv.not_modelled = [...r.pv.not_modelled, 'the stated obstructions (Brief 136) on the arrays: an array has no position on the site, so its sun is not shaded by them']
      const self_w = new Float64Array(H), export_w = new Float64Array(H)
      for (let h = 0; h < H; h++) { const a = r.pv.ac_w[h], e = s.electricity_w[h]; self_w[h] = Math.min(a, e); export_w[h] = a - self_w[h] }
      const kwh = (w: Float64Array) => w.reduce((x, v) => x + v, 0) / 1000
      split = { self_w, export_w }
      const self_kwh = kwh(self_w)
      pv = { ok: true, value: { ...r.pv, use: { self_kwh, export_kwh: kwh(export_w), grid_import_kwh: s.by_fuel.electricity - self_kwh, self_w, export_w } } }
    }
  }
  const peaks = runPeaks(lines, hours, split ? split.self_w : null)
  const held = pv && !pv.ok ? [{ path: 'energy.pv', message: 'waits for the PV arrays above to be complete (its total would leave PV out)' }] : null
  const part = <T>(stated: unknown, run: () => { ok: true; v: T } | { ok: false; missing: AccountMissing[] }): Part<T> => {
    if (stated == null) return null
    if (held) return { ok: false, missing: held }
    const r = run()
    return r.ok ? { ok: true, value: r.v } : r
  }
  const carbon = part(energy?.carbon, () => { const r = runCarbon(energy!.carbon!, lines, hours, s.floor_m2, split); return r.ok ? { ok: true, v: r.carbon } : r })
  const cost = part(energy?.cost, () => { const r = runCost(energy!.cost!, lines, hours, s.floor_m2, split); return r.ok ? { ok: true, v: r.cost } : r })
  return { peaks, pv, carbon, cost }
}
