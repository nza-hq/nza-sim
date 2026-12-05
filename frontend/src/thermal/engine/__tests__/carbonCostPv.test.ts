/**
 * Brief 131 referee (a): hand calculations for carbon, running cost, peak demand and solar PV.
 *
 * Carbon, cost and peak run on constructed hourly draws whose answers are worked here by month and by band (not by
 * walking the hours as the engine does). PV: one clear-sky hour on the committed Denver TMY3 file worked from the
 * published formulas (Cooper declination, equation of time, Perez 1990, Fresnel cover, PVWatts DC and inverter), the
 * Fuentes model at its INOCT rating condition, and an annual figure from performance-ratio terms. London is the
 * EnergyPlus referee's weather (scripts/131_pv_referee.mts); it is not committed (EPW files never are), so this test
 * uses Denver, which runs from a fresh checkout.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runCarbon, runCost, type PvSplit } from '../carbon'
import { runPeaks, type EndUseHourly } from '../peak'
import { FuentesCellTemp, pvAcW, pvDcW, pvIam, runPv, PV_MODULE } from '../pv'
import { solarOnSurface, type SolarOptions } from '../solar'
import type { Weather } from '../types'
import { MOS, readMos } from './denver'
import type { PvArray } from '../../schema/energy'
import { EnergyInputs } from '../../schema/energy'

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
function calendar(): Weather['hours'] {
  const n = 8760
  const h = { count: n, month: new Int8Array(n), day: new Int8Array(n), hour: new Int8Array(n) } as unknown as Weather['hours']
  let i = 0
  for (let m = 1; m <= 12; m++) for (let d = 1; d <= MONTH_DAYS[m - 1]; d++) for (let hr = 1; hr <= 24; hr++, i++) { h.month[i] = m; h.day[i] = d; h.hour[i] = hr }
  return h
}
const hours = calendar()
const H = hours.count
const fill = (f: (i: number) => number) => Float64Array.from({ length: H }, (_, i) => f(i))
const exact = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(b)))

// Constructed draws, W: gas heating 10 kW every hour of January; lighting 2 kW all year; small power 1 kW in clock
// hours 9 to 17 (EPW hours 10–17) every day; a heat pump 3 kW at 07:00–08:00 (EPW hour 8) on 15 January only.
const jan = (i: number) => hours.month[i] === 1
const lines: EndUseHourly[] = [
  { end_use: 'heating', fuel: 'gas', w: fill((i) => (jan(i) ? 10000 : 0)) },
  { end_use: 'heating', fuel: 'electricity', w: fill((i) => (jan(i) && hours.day[i] === 15 && hours.hour[i] === 8 ? 3000 : 0)) },
  { end_use: 'lighting', fuel: 'electricity', w: fill(() => 2000) },
  { end_use: 'small_power', fuel: 'electricity', w: fill((i) => (hours.hour[i] >= 10 && hours.hour[i] <= 17 ? 1000 : 0)) },
]
// PV, constructed: 0.5 kW used on site and 1 kW exported in EPW hours 11–15 every day.
const mid = (i: number) => hours.hour[i] >= 11 && hours.hour[i] <= 15
const pv: PvSplit = { self_w: fill((i) => (mid(i) ? 500 : 0)), export_w: fill((i) => (mid(i) ? 1000 : 0)) }
const MONTHLY = [0.25, 0.24, 0.22, 0.2, 0.18, 0.16, 0.15, 0.16, 0.18, 0.2, 0.22, 0.24]
const FLOOR = 250

describe('Brief 131 carbon: hand calculation (exact)', () => {
  it('annual factors: each line, PV lines, by fuel, total and per m²', () => {
    const r = runCarbon({ source: 'test factors', kg_per_kwh: { electricity: 0.207, gas: 0.1829 }, export_kg_per_kwh: 0.1 }, lines, hours, FLOOR, pv)
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    const c = r.carbon
    const gasKwh = 31 * 24 * 10, hpKwh = 3, lightKwh = 8760 * 2, spKwh = 365 * 8 * 1
    exact(c.lines.find((l) => l.fuel === 'gas')!.kg, gasKwh * 0.1829)
    exact(c.lines.find((l) => l.end_use === 'heating' && l.fuel === 'electricity')!.kg, hpKwh * 0.207)
    exact(c.lines.find((l) => l.end_use === 'lighting')!.kg, lightKwh * 0.207)
    exact(c.lines.find((l) => l.end_use === 'small_power')!.kg, spKwh * 0.207)
    exact(c.pv_self!.kg, -365 * 5 * 0.5 * 0.207)
    exact(c.pv_export!.kg, -365 * 5 * 1 * 0.1)
    const elec = (hpKwh + lightKwh + spKwh) * 0.207 - 365 * 5 * 0.5 * 0.207 - 365 * 5 * 0.1
    exact(c.by_fuel.find((f) => f.fuel === 'electricity')!.kg, elec)
    exact(c.total_kg, elec + gasKwh * 0.1829)
    exact(c.kg_per_m2, c.total_kg / FLOOR)
    // Rule 9: the shown lines sum to the total.
    exact(c.lines.reduce((s, l) => s + l.kg, 0) + c.pv_self!.kg + c.pv_export!.kg, c.total_kg)
  })
  it('monthly electricity factors: by month, days × hours × kW × factor', () => {
    const r = runCarbon({ source: 'test', kg_per_kwh: { gas: 0.1829 }, electricity_monthly_kg_per_kwh: MONTHLY, export_kg_per_kwh: 0 }, lines, hours, FLOOR, pv)
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    const byMonth = (kwhPerDay: number) => MONTH_DAYS.reduce((s, d, m) => s + d * kwhPerDay * MONTHLY[m], 0)
    exact(r.carbon.lines.find((l) => l.end_use === 'lighting')!.kg, byMonth(48))
    exact(r.carbon.lines.find((l) => l.end_use === 'small_power')!.kg, byMonth(8))
    exact(r.carbon.lines.find((l) => l.end_use === 'heating' && l.fuel === 'electricity')!.kg, 3 * MONTHLY[0])
    exact(r.carbon.pv_self!.kg, -byMonth(2.5))
    exact(r.carbon.pv_export!.kg, 0)
    expect(r.carbon.electricity_factor).toBe('monthly')
  })
  it('refuses, by path, a used fuel with no factor and an export with no credit stated; lists a factor not used', () => {
    const r = runCarbon({ source: 'x', kg_per_kwh: { electricity: 0.2, oil: 0.25 } }, lines, hours, FLOOR, pv)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.missing.map((m) => m.path).sort()).toEqual(['energy.carbon.export_kg_per_kwh', 'energy.carbon.kg_per_kwh.gas'])
    const ok = runCarbon({ source: 'x', kg_per_kwh: { electricity: 0.2, gas: 0.18, oil: 0.25 } }, lines, hours, FLOOR, null)
    expect(ok.ok && ok.carbon.not_modelled).toEqual(['carbon factor for oil (the building uses none)'])
  })
})

describe('Brief 131 cost: hand calculation (exact)', () => {
  const tou = [{ from_hour: 0, to_hour: 7, unit_p_per_kwh: 8 }, { from_hour: 7, to_hour: 24, unit_p_per_kwh: 25 }]
  it('time-of-use electricity, gas, standing charges, PV saving and export income', () => {
    const r = runCost({ source: 'test tariff', tariffs: { electricity: { unit_p_per_kwh: null, standing_p_per_day: 50 }, gas: { unit_p_per_kwh: 6, standing_p_per_day: 30 } }, electricity_tou: tou, export_p_per_kwh: 15 }, lines, hours, FLOOR, pv)
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    const c = r.cost
    // Lighting 2 kW: per day 7 h at 8 p and 17 h at 25 p.
    exact(c.lines.find((l) => l.end_use === 'lighting')!.gbp, (365 * 2 * (7 * 8 + 17 * 25)) / 100)
    // Small power: clock hours 9–17, all in the 25 p band.
    exact(c.lines.find((l) => l.end_use === 'small_power')!.gbp, (365 * 8 * 25) / 100)
    // The heat pump's hour is clock 07:00–08:00: the 25 p band.
    exact(c.lines.find((l) => l.end_use === 'heating' && l.fuel === 'electricity')!.gbp, (3 * 25) / 100)
    exact(c.lines.find((l) => l.fuel === 'gas')!.gbp, (744 * 10 * 6) / 100)
    exact(c.standing.find((s) => s.fuel === 'electricity')!.gbp, (365 * 50) / 100)
    exact(c.standing.find((s) => s.fuel === 'gas')!.gbp, (365 * 30) / 100)
    exact(c.pv_self!.gbp, -(365 * 5 * 0.5 * 25) / 100)
    exact(c.pv_export!.gbp, -(365 * 5 * 1 * 15) / 100)
    const all = c.lines.reduce((s, l) => s + l.gbp, 0) + c.standing.reduce((s, l) => s + l.gbp, 0) + c.pv_self!.gbp + c.pv_export!.gbp
    exact(c.total_gbp, all)
    exact(c.by_fuel.reduce((s, f) => s + f.gbp, 0), c.total_gbp)
    exact(c.gbp_per_m2, c.total_gbp / FLOOR)
  })
  it('flat electricity rate', () => {
    const r = runCost({ source: 't', tariffs: { electricity: { unit_p_per_kwh: 24.5, standing_p_per_day: 60 }, gas: { unit_p_per_kwh: 6.2, standing_p_per_day: 31 } } }, lines, hours, FLOOR, null)
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    exact(r.cost.total_gbp, ((3 + 17520 + 2920) * 24.5 + 7440 * 6.2 + 365 * (60 + 31)) / 100)
  })
  it('refuses a missing tariff, overlapping or incomplete bands and a missing export price, by path', () => {
    const base = { source: 't', tariffs: { electricity: { unit_p_per_kwh: null, standing_p_per_day: 50 } } }
    const a = runCost({ ...base, electricity_tou: [{ from_hour: 0, to_hour: 8, unit_p_per_kwh: 8 }, { from_hour: 7, to_hour: 24, unit_p_per_kwh: 25 }] }, lines, hours, FLOOR, pv)
    expect(!a.ok && a.missing.map((m) => m.path).sort()).toEqual(['energy.cost.electricity_tou[1]', 'energy.cost.export_p_per_kwh', 'energy.cost.tariffs.gas'])
    const b = runCost({ ...base, tariffs: { ...base.tariffs, gas: { unit_p_per_kwh: 6, standing_p_per_day: 0 } }, electricity_tou: [{ from_hour: 0, to_hour: 7, unit_p_per_kwh: 8 }], export_p_per_kwh: 0 }, lines, hours, FLOOR, pv)
    expect(!b.ok && b.missing[0].message).toMatch(/7:00 to 8:00 has no rate/)
  })
})

describe('Brief 131 peak demand: hand calculation (exact)', () => {
  it('the year\'s and each month\'s highest hour, its time, and the end uses that make it up', () => {
    const r = runPeaks(lines, hours, pv.self_w)
    // Electricity: 2 + 1 kW every working hour; 15 Jan 07:00–08:00 adds the heat pump but no small power (2 + 3 = 5 kW).
    expect(r.electricity!.year.kw).toBe(5)
    expect([r.electricity!.year.month, r.electricity!.year.day, r.electricity!.year.hour]).toEqual([1, 15, 8])
    expect(r.electricity!.year.lines).toEqual([{ what: 'heating', kw: 3 }, { what: 'lighting', kw: 2 }])
    // February: 3 kW, first at 1 Feb EPW hour 10 (ties go to the earliest hour).
    expect(r.electricity!.months[1]).toMatchObject({ kw: 3, day: 1, hour: 10 })
    expect(r.gas!.year).toMatchObject({ kw: 10, month: 1, day: 1, hour: 1 })
    expect(r.gas!.months[1]).toBeNull()
    // Grid import: PV used on site takes 0.5 kW off hours 11–15; the import peak stays 5 kW on 15 Jan; in Feb it is 3 kW at hour 10.
    expect(r.grid_import!.year.kw).toBe(5)
    expect(r.grid_import!.months[1]).toMatchObject({ kw: 3, hour: 10 })
    const noon = runPeaks(lines.filter((l) => l.end_use !== 'heating'), hours, pv.self_w).grid_import!.months[5]!
    expect(noon.hour).toBe(10)
    expect(r.resolution).toMatch(/hourly mean/)
  })
})

// ── PV ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const W = readMos(readFileSync(MOS))
const SOLAR: SolarOptions = { albedo: 0.2, sun_day: 'actual', solar_time: 'apparent', sky: 'perez' }
const S1: PvArray = { id: 's1', tilt_deg: 35, azimuth_deg: 180, dc_kwp: 10, module_type: 'standard', mounting: 'open_rack', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1 }

describe('Brief 131 PV: a clear-sky hour worked by hand (Denver TMY3)', () => {
  const r = runPv([S1], W, SOLAR)
  if (!r.ok) throw new Error(JSON.stringify(r.missing))
  const a = r.pv.arrays[0]
  // The clearest hour near noon in June: highest DNI among hours 11–14.
  const h = [...Array(W.hours.count).keys()].filter((i) => W.hours.month[i] === 6 && W.hours.hour[i] >= 12 && W.hours.hour[i] <= 14).sort((x, y) => W.hours.direct_normal[y] - W.hours.direct_normal[x])[0]
  const dni = W.hours.direct_normal[h], dhi = W.hours.diffuse_horizontal[h]
  const D = Math.PI / 180
  // Sun: day of year, apparent solar time (Duffie & Beckman 1.5.2–1.5.3), Cooper's declination, altitude and azimuth.
  const n = 151 + W.hours.day[h]
  const B = (2 * Math.PI * (n - 1)) / 365
  const E = 229.2 * (0.000075 + 0.001868 * Math.cos(B) - 0.032077 * Math.sin(B) - 0.014615 * Math.cos(2 * B) - 0.04089 * Math.sin(2 * B))
  const solarHour = W.hours.hour[h] - 0.5 + (4 * (W.header.longitude - 15 * W.header.time_zone) + E) / 60
  const decl = 23.45 * D * Math.sin((2 * Math.PI * (284 + n)) / 365)
  const lat = W.header.latitude * D, omega = (solarHour - 12) * 15 * D
  const sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(omega)
  const zen = Math.acos(sinAlt)
  // Incidence on a 35° south plane (Duffie & Beckman 1.6.3 with γ = 0 measured from south).
  const beta = 35 * D
  const cosT = Math.sin(decl) * Math.sin(lat) * Math.cos(beta) - Math.sin(decl) * Math.cos(lat) * Math.sin(beta)
    + Math.cos(decl) * Math.cos(lat) * Math.cos(beta) * Math.cos(omega) + Math.cos(decl) * Math.sin(lat) * Math.sin(beta) * Math.cos(omega)
  // Perez 1990 (Table 6 coefficients), ε bins, Δ with air mass (Kasten–Young at the site's pressure ratio).
  const zDeg = zen / D
  const am = (1 - (0.1 * W.header.elevation) / 1000) / (Math.cos(zen) + 0.15 * (93.9 - zDeg) ** -1.253)
  const k = 1.041 * zen ** 3
  const eps = ((dhi + dni) / dhi + k) / (1 + k)
  const delta = (dhi * am) / 1353
  const bins = [1.065, 1.23, 1.5, 1.95, 2.8, 4.5, 6.2]
  const f = [[-0.0083117, 0.5877285, -0.0620636, -0.0596012, 0.0721249, -0.0220216], [0.1299457, 0.6825954, -0.1513752, -0.0189325, 0.065965, -0.0288748],
    [0.3296958, 0.4868735, -0.2210958, 0.055414, -0.0639588, -0.0260542], [0.5682053, 0.1874525, -0.295129, 0.1088631, -0.1519229, -0.0139754],
    [0.873028, -0.3920403, -0.3616149, 0.2255647, -0.4620442, 0.0012448], [1.1326077, -1.2367284, -0.4118494, 0.2877813, -0.8230357, 0.0558651],
    [1.0601591, -1.5999137, -0.3589221, 0.2642124, -1.127234, 0.1310694], [0.677747, -0.3272588, -0.2504286, 0.1561313, -1.3765031, 0.2506212]][bins.filter((x) => eps >= x).length]
  const F1 = Math.max(0, f[0] + f[1] * delta + f[2] * zen), F2 = f[3] + f[4] * delta + f[5] * zen
  const sky = dhi * ((1 - F1) * (1 + Math.cos(beta)) / 2 + F1 * Math.max(0, cosT) / Math.max(Math.cos(85 * D), sinAlt) + F2 * Math.sin(beta))
  const ground = (dni * sinAlt + dhi) * 0.2 * (1 - Math.cos(beta)) / 2
  const poa = dni * cosT + sky + ground
  it('plane-of-array irradiance within 0.5 %', () => {
    expect(dni).toBeGreaterThan(800)
    expect(Math.abs(a.poa_w_m2[h] / poa - 1)).toBeLessThan(0.005)
  })
  it('AC within 0.5 % given the engine\'s cell temperature; the DC and AC chain exactly', () => {
    // Cover: Fresnel at n 1.526 with Bouguer K L = 0.008, normalised at 1°.
    const tau = (th: number) => {
      const t1 = th * D, t2 = Math.asin(Math.sin(t1) / 1.526)
      const rho = 0.5 * (Math.sin(t2 - t1) ** 2 / Math.sin(t2 + t1) ** 2 + Math.tan(t2 - t1) ** 2 / Math.tan(t2 + t1) ** 2)
      return (1 - rho) * Math.exp(-0.008 / Math.cos(t2))
    }
    const aoi = Math.acos(cosT) / D
    const tpoa = poa - (1 - tau(aoi) / tau(1)) * dni * cosT
    const tc = a.tcell_c[h]
    const dc = 10000 * (1 - 0.0047 * (tc - 25)) * tpoa / 1000 * 0.86
    const plr = dc / ((10000 / 1.1) / 0.96)
    const ac = Math.min(10000 / 1.1, dc * (-0.0162 * plr - 0.0059 / plr + 0.9858) * 0.96 / 0.9637)
    expect(Math.abs(a.ac_w[h] / ac - 1)).toBeLessThan(0.005)
    // Given the engine's own POA and cell temperature, its DC and AC follow the formulas exactly.
    const tp2 = a.poa_w_m2[h] - (1 - pvIam(aoi, false)) * dni * cosT
    exact(a.dc_w[h], pvDcW(10000, PV_MODULE.standard.gamma, tp2, tc, 14))
    exact(a.ac_w[h], pvAcW(a.dc_w[h], 10000, 1.1, 96))
    expect(Math.abs(a.dc_w[h] / dc - 1)).toBeLessThan(0.005)
  })
})

describe('Brief 131 PV: Fuentes at its rating condition', () => {
  // INOCT: 800 W/m², 20 °C, 1 m/s at the module (1 m/s at 5 m ⇒ the weather's 9.144 m wind ÷ (5/9.144)^0.2).
  const wind = (1 - 0.0001) / (5 / 9.144) ** 0.2
  for (const [inoct, name] of [[45, 'open rack'], [49, 'roof mount']] as const) {
    it(`${name}: steady cell temperature within 1 K of ${inoct} °C`, () => {
      const c = new FuentesCellTemp(inoct)
      let t = 0
      for (let i = 0; i < 48; i++) t = c.step(800, wind, 20)
      expect(Math.abs(t - inoct)).toBeLessThan(1)
    })
  }
})

describe('Brief 131 PV: annual figure from performance-ratio terms (Denver TMY3)', () => {
  it('kWp × POA × (1 − losses) × η_inv × (1 + γ (T̄ − 25)) × cover, within 3 %', () => {
    const r = runPv([S1], W, SOLAR)
    if (!r.ok) throw new Error()
    const a = r.pv.arrays[0]
    const irr = solarOnSurface(W, 180, 35, SOLAR)
    let poa = 0, poaT = 0, coverLoss = 0
    for (let h = 0; h < W.hours.count; h++) {
      const g = a.poa_w_m2[h]
      if (!(g > 0)) continue
      poa += g; poaT += g * a.tcell_c[h]
      const c = irr.cos_incidence[h]
      if (c > 0) coverLoss += (1 - pvIam(Math.acos(c) / (Math.PI / 180), false)) * W.hours.direct_normal[h] * c
    }
    const tBar = poaT / poa
    const est = 10 * (poa / 1000) * 0.86 * 0.96 * (1 - 0.0047 * (tBar - 25)) * (1 - coverLoss / poa)
    expect(Math.abs(a.ac_kwh / est - 1)).toBeLessThan(0.03)
    // Monthly AC sums to the year (Rule 9).
    expect(Math.abs(a.monthly_ac_kwh.reduce((s, x) => s + x, 0) - a.ac_kwh)).toBeLessThan(1e-9 * a.ac_kwh)
  })
  it('size by area × efficiency equals the same kWp; both or neither is refused by path', () => {
    const a = runPv([S1], W, SOLAR), b = runPv([{ ...S1, dc_kwp: null, area_m2: 50, module_efficiency: 0.2 }], W, SOLAR)
    if (!a.ok || !b.ok) throw new Error()
    expect(b.pv.arrays[0].dc_kwp).toBeCloseTo(10, 12)
    expect(b.pv.ac_kwh).toBeCloseTo(a.pv.ac_kwh, 6)
    const c = runPv([{ ...S1, area_m2: 50, module_efficiency: 0.2 }], W, SOLAR)
    expect(!c.ok && c.missing[0].path).toBe('energy.pv.arrays[0]')
    const d = runPv([{ ...S1, dc_kwp: null, area_m2: 50 }], W, SOLAR)
    expect(!d.ok && d.missing[0].path).toBe('energy.pv.arrays[0].module_efficiency')
  })
  it('the schema takes the inputs as stated and rejects an unknown field', () => {
    expect(EnergyInputs.safeParse({ pv: { arrays: [S1] }, carbon: null }).success).toBe(true)
    expect(EnergyInputs.safeParse({ pv: { arrays: [{ ...S1, shading: 0.1 }] } }).success).toBe(false)
  })
})
