/**
 * Brief 131 Part 3: operational carbon and running cost, from the systems engine's own hourly draws by end use and fuel
 * (never recalculated) and, with PV, the hourly PV used on site and exported (pv.ts, accounts.ts).
 *
 * Carbon   each end use × fuel line: Σ_h kWh_h × factor (kgCO2e/kWh). Electricity takes the annual factor, or twelve
 *          stated monthly factors by the hour's month. No hourly grid factor: no published hourly UK factor set is
 *          bundled (DESNZ publishes annual factors), so none is offered (stated in the label). PV used on site is its own
 *          line, −Σ kWh_self × the electricity factor of that hour's month; PV exported is its own line, −Σ kWh_export ×
 *          the stated export factor (0 for no credit). Rule 9: the lines sum to the total.
 * Cost     each end use × fuel line: Σ_h kWh_h × unit rate (p/kWh), electricity's rate from its time-of-use band by the
 *          hour's clock hour when bands are stated. Standing charges are their own lines: p/day × days in the weather year
 *          (hours ÷ 24), for each fuel the building uses (electricity also whenever PV is stated). PV used on site is a
 *          saving line at that hour's electricity rate; export is an income line at the stated export price.
 *
 * Every factor and price is the document's (energy.carbon, energy.cost), with the source it names; nothing is filled in.
 * A fuel the building uses with no factor or tariff, an export with no export factor or price, and bands that do not
 * cover each hour of the day once are refusals, named by path. Stated but not used (a fuel the building does not use,
 * the flat electricity rate under bands) is listed in `not_modelled`.
 */
import type { CarbonInputs, CostInputs } from '../schema/energy'
import { FUELS, type EndUse, type Fuel } from './systems'
import type { EndUseHourly } from './peak'
import type { Weather } from './types'

export interface AccountMissing { path: string; message: string }
export const CARBON_METHOD = 'Delivered energy × stated factor per fuel (kgCO2e/kWh); electricity annual or monthly; no hourly grid factor (no published hourly set bundled)'
export const COST_METHOD = 'Delivered energy × stated unit rate per fuel (electricity by time-of-use band where stated, on the weather file\'s standard-time clock: British Summer Time is not applied) + standing charges per day'

/** PV's hourly split against the building's electricity, W (accounts.ts). */
export interface PvSplit { self_w: Float64Array; export_w: Float64Array }

export interface CarbonLine { end_use: EndUse; fuel: Fuel; kwh: number; kg: number }
export interface CarbonResults {
  source: string
  method: string
  /** 'annual' or 'monthly' electricity factor; the factors as used, kg/kWh. */
  electricity_factor: 'annual' | 'monthly'
  factors: { fuel: Fuel; kg_per_kwh: number }[]
  electricity_monthly_kg_per_kwh: number[] | null
  lines: CarbonLine[]
  /** PV used on site and exported (negative kg); null without PV. */
  pv_self: { kwh: number; kg: number } | null
  pv_export: { kwh: number; kg: number; kg_per_kwh: number } | null
  by_fuel: { fuel: Fuel; kg: number }[]
  total_kg: number
  kg_per_m2: number
  not_modelled: string[]
}

export interface CostLine { end_use: EndUse; fuel: Fuel; kwh: number; gbp: number }
export interface CostResults {
  source: string
  method: string
  lines: CostLine[]
  standing: { fuel: Fuel; p_per_day: number; days: number; gbp: number }[]
  pv_self: { kwh: number; gbp: number } | null
  pv_export: { kwh: number; gbp: number; p_per_kwh: number } | null
  /** The rates as used: per fuel, and electricity's bands when stated. */
  rates: { fuel: Fuel; unit_p_per_kwh: number | null; standing_p_per_day: number }[]
  electricity_tou: { from_hour: number; to_hour: number; unit_p_per_kwh: number }[] | null
  by_fuel: { fuel: Fuel; gbp: number }[]
  total_gbp: number
  gbp_per_m2: number
  not_modelled: string[]
}

const sumKwh = (w: Float64Array) => { let s = 0; for (let h = 0; h < w.length; h++) s += w[h]; return s / 1000 }
const usedFuels = (lines: readonly EndUseHourly[]) => FUELS.filter((f) => lines.some((l) => l.fuel === f && sumKwh(l.w) > 0))

export function runCarbon(c: CarbonInputs, lines: readonly EndUseHourly[], hours: Weather['hours'], floorM2: number, pv: PvSplit | null, path = 'energy.carbon'): { ok: true; carbon: CarbonResults } | { ok: false; missing: AccountMissing[] } {
  const missing: AccountMissing[] = []
  const used = usedFuels(lines)
  const monthly = c.electricity_monthly_kg_per_kwh ?? null
  const not_modelled: string[] = []
  for (const f of used) {
    if (f === 'electricity' && monthly) continue
    if (c.kg_per_kwh[f] == null) missing.push({ path: `${path}.kg_per_kwh.${f}`, message: `needs a carbon factor for ${f.replace('_', ' ')} (kgCO2e/kWh)` })
  }
  for (const f of FUELS) if (c.kg_per_kwh[f] != null && !used.includes(f) && !(f === 'electricity' && pv)) not_modelled.push(`carbon factor for ${f.replace('_', ' ')} (the building uses none)`)
  if (monthly && c.kg_per_kwh.electricity != null) not_modelled.push('the annual electricity factor (the monthly factors are used)')
  const exportKwh = pv ? sumKwh(pv.export_w) : 0
  if (exportKwh > 0 && c.export_kg_per_kwh == null) missing.push({ path: `${path}.export_kg_per_kwh`, message: 'needs the carbon credit for exported PV (kgCO2e/kWh; 0 for none)' })
  if (pv && !used.includes('electricity') && !monthly && c.kg_per_kwh.electricity == null) missing.push({ path: `${path}.kg_per_kwh.electricity`, message: 'needs a carbon factor for electricity (kgCO2e/kWh)' })
  if (missing.length) return { ok: false, missing }
  const elecF = (h: number) => (monthly ? monthly[hours.month[h] - 1] : c.kg_per_kwh.electricity!)
  const out: CarbonLine[] = []
  for (const l of lines) {
    const kwh = sumKwh(l.w)
    if (!(kwh > 0)) continue
    let kg = 0
    if (l.fuel === 'electricity') for (let h = 0; h < l.w.length; h++) kg += (l.w[h] / 1000) * elecF(h)
    else kg = kwh * c.kg_per_kwh[l.fuel]!
    out.push({ end_use: l.end_use, fuel: l.fuel, kwh, kg })
  }
  let pv_self: CarbonResults['pv_self'] = null, pv_export: CarbonResults['pv_export'] = null
  if (pv) {
    let kg = 0
    for (let h = 0; h < pv.self_w.length; h++) kg -= (pv.self_w[h] / 1000) * elecF(h)
    pv_self = { kwh: sumKwh(pv.self_w), kg }
    const f = c.export_kg_per_kwh ?? 0
    pv_export = { kwh: exportKwh, kg: -exportKwh * f, kg_per_kwh: f }
  }
  const by = new Map<Fuel, number>()
  for (const l of out) by.set(l.fuel, (by.get(l.fuel) ?? 0) + l.kg)
  if (pv) by.set('electricity', (by.get('electricity') ?? 0) + pv_self!.kg + pv_export!.kg)
  const by_fuel = FUELS.filter((f) => by.has(f)).map((fuel) => ({ fuel, kg: by.get(fuel)! }))
  const total_kg = by_fuel.reduce((s, f) => s + f.kg, 0)
  return {
    ok: true,
    carbon: {
      source: c.source, method: CARBON_METHOD, electricity_factor: monthly ? 'monthly' : 'annual',
      factors: FUELS.filter((f) => c.kg_per_kwh[f] != null).map((fuel) => ({ fuel, kg_per_kwh: c.kg_per_kwh[fuel]! })),
      electricity_monthly_kg_per_kwh: monthly ? [...monthly] : null,
      lines: out, pv_self, pv_export, by_fuel, total_kg, kg_per_m2: total_kg / floorM2, not_modelled,
    },
  }
}

/** Checks time-of-use bands cover each clock hour 0–23 exactly once; returns each hour's rate, or the refusal. */
function touRates(bands: NonNullable<CostInputs['electricity_tou']>, path: string): number[] | AccountMissing {
  const rate = new Array<number | null>(24).fill(null)
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i]
    if (b.to_hour <= b.from_hour) return { path: `${path}[${i}]`, message: `a band must end after it starts (${b.from_hour} to ${b.to_hour})` }
    for (let k = b.from_hour; k < b.to_hour; k++) {
      if (rate[k] != null) return { path: `${path}[${i}]`, message: `the bands overlap at ${k}:00` }
      rate[k] = b.unit_p_per_kwh
    }
  }
  const gap = rate.findIndex((r) => r == null)
  if (gap >= 0) return { path, message: `the bands must cover every hour of the day; ${gap}:00 to ${gap + 1}:00 has no rate` }
  return rate as number[]
}

export function runCost(c: CostInputs, lines: readonly EndUseHourly[], hours: Weather['hours'], floorM2: number, pv: PvSplit | null, path = 'energy.cost'): { ok: true; cost: CostResults } | { ok: false; missing: AccountMissing[] } {
  const missing: AccountMissing[] = []
  const used = usedFuels(lines)
  const meters = FUELS.filter((f) => used.includes(f) || (f === 'electricity' && pv))
  const bands = c.electricity_tou ?? null
  const not_modelled: string[] = []
  let hourRate: number[] | null = null
  if (bands) {
    const r = touRates(bands, `${path}.electricity_tou`)
    if (Array.isArray(r)) hourRate = r
    else missing.push(r)
  }
  for (const f of meters) {
    const t = c.tariffs[f]
    if (t == null) { missing.push({ path: `${path}.tariffs.${f}`, message: `needs a tariff for ${f.replace('_', ' ')} (unit rate p/kWh and standing charge p/day)` }); continue }
    if (t.unit_p_per_kwh == null && !(f === 'electricity' && bands)) missing.push({ path: `${path}.tariffs.${f}.unit_p_per_kwh`, message: `needs a unit rate for ${f.replace('_', ' ')} (p/kWh)` })
    if (f === 'electricity' && bands && t.unit_p_per_kwh != null) not_modelled.push('the flat electricity unit rate (the time-of-use bands are used)')
  }
  for (const f of FUELS) if (c.tariffs[f] != null && !meters.includes(f)) not_modelled.push(`tariff for ${f.replace('_', ' ')} (the building uses none)`)
  const exportKwh = pv ? sumKwh(pv.export_w) : 0
  if (exportKwh > 0 && c.export_p_per_kwh == null) missing.push({ path: `${path}.export_p_per_kwh`, message: 'needs the price paid for exported PV (p/kWh; 0 for none)' })
  if (missing.length) return { ok: false, missing }
  const elecRate = (h: number) => (hourRate ? hourRate[hours.hour[h] - 1] : c.tariffs.electricity!.unit_p_per_kwh!)
  const out: CostLine[] = []
  for (const l of lines) {
    const kwh = sumKwh(l.w)
    if (!(kwh > 0)) continue
    let p = 0
    if (l.fuel === 'electricity') for (let h = 0; h < l.w.length; h++) p += (l.w[h] / 1000) * elecRate(h)
    else p = kwh * c.tariffs[l.fuel]!.unit_p_per_kwh!
    out.push({ end_use: l.end_use, fuel: l.fuel, kwh, gbp: p / 100 })
  }
  const days = hours.count / 24
  const standing = meters.map((fuel) => { const pd = c.tariffs[fuel]!.standing_p_per_day; return { fuel, p_per_day: pd, days, gbp: (pd * days) / 100 } })
  let pv_self: CostResults['pv_self'] = null, pv_export: CostResults['pv_export'] = null
  if (pv) {
    let p = 0
    for (let h = 0; h < pv.self_w.length; h++) p -= (pv.self_w[h] / 1000) * elecRate(h)
    pv_self = { kwh: sumKwh(pv.self_w), gbp: p / 100 }
    const ep = c.export_p_per_kwh ?? 0
    pv_export = { kwh: exportKwh, gbp: -(exportKwh * ep) / 100, p_per_kwh: ep }
  }
  const by = new Map<Fuel, number>()
  for (const l of out) by.set(l.fuel, (by.get(l.fuel) ?? 0) + l.gbp)
  for (const s of standing) by.set(s.fuel, (by.get(s.fuel) ?? 0) + s.gbp)
  if (pv) by.set('electricity', (by.get('electricity') ?? 0) + pv_self!.gbp + pv_export!.gbp)
  const by_fuel = FUELS.filter((f) => by.has(f)).map((fuel) => ({ fuel, gbp: by.get(fuel)! }))
  const total_gbp = by_fuel.reduce((s, f) => s + f.gbp, 0)
  return {
    ok: true,
    cost: {
      source: c.source, method: COST_METHOD, lines: out, standing, pv_self, pv_export,
      rates: meters.map((fuel) => ({ fuel, unit_p_per_kwh: fuel === 'electricity' && hourRate ? null : c.tariffs[fuel]!.unit_p_per_kwh, standing_p_per_day: c.tariffs[fuel]!.standing_p_per_day })),
      electricity_tou: hourRate ? bands!.map((b) => ({ ...b })) : null,
      by_fuel, total_gbp, gbp_per_m2: total_gbp / floorM2, not_modelled,
    },
  }
}
