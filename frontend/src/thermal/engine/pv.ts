/**
 * Brief 131 Part 3: solar PV arrays, hour by hour. Method: PVWatts version 5 (Dobos, A. P. 2014, "PVWatts Version 5
 * Manual", NREL/TP-6A20-62641) as NREL's System Advisor Model core implements it (SSC `cmod_pvwattsv5.cpp`,
 * `lib_pvwatts.cpp`, `lib_pv_incidence_modifier.cpp`, develop branch read 4 Dec 2026), which is the code EnergyPlus
 * 25.2's Generator:PVWatts calls (PVWatts.cc, module `pvwattsv5_1ts`). Ported, not linked: the constants below are SSC's.
 *
 *   plane of array   POA = beam + sky diffuse + ground reflected, from `solar.ts` with the run's own solar options (Perez
 *                    sky, apparent solar time, the stated albedo). PVWatts computes its own (SSC irrad, Perez, Michalsky
 *                    sun position); the difference is measured in the referee (docs/audit/131/referee.md).
 *   cover            transmitted POA = POA − (1 − IAM(θ)) · DNI · cos θ for 0.5° < θ < 89.5°, IAM the De Soto (2006)
 *                    Fresnel + Bouguer model of the glass (n 1.526, K 4 /m, L 2 mm; premium modules an AR coat n 1.3),
 *                    normalised to its value at 1°.
 *   cell temperature Fuentes (1987, SAND85-0330) transient model as PVWatts holds it, from the (untransmitted) POA, the
 *                    dry bulb and the wind at 5 m (Menicucci and Hall power law from 9.144 m), installed NOCT 45 °C open
 *                    rack, 49 °C roof mount; the previous hour's module temperature carries over (reset to the air at night).
 *   DC               P_dc0 · (1 + γ (T_cell − 25)) · transmitted POA / 1000 · (1 − losses), γ −0.47 / −0.35 / −0.20 %/K
 *                    standard / premium / thin film.
 *   AC               PVWatts' part-load inverter: η = (−0.0162 · plr − 0.0059 / plr + 0.9858) · η_nom / 0.9637, plr =
 *                    DC ÷ (P_ac0 / η_nom), P_ac0 = P_dc0 ÷ DC/AC ratio; clipped at P_ac0; never negative.
 *
 * Out of scope, stated with every result: overshading of the arrays (by the building, neighbours or other rows), snow,
 * degradation over the years, batteries, tracking. Soiling, wiring and mismatch are inside the stated system losses.
 */
import { solarOnSurface, type SolarOptions } from './solar'
import type { Weather } from './types'
import type { PvArray } from '../schema/energy'

export const PV_METHOD = 'PVWatts v5 (Dobos 2014, NREL/TP-6A20-62641; SSC pvwattsv5 as EnergyPlus Generator:PVWatts)'
export const PV_NOT_MODELLED = ['overshading of the arrays', 'snow', 'degradation over the years', 'batteries']

/** PVWatts v5 module types: temperature coefficient of power, per kelvin, and an anti-reflective cover (SSC setup_system_inputs). */
export const PV_MODULE = {
  standard: { gamma: -0.0047, ar_glass: false },
  premium: { gamma: -0.0035, ar_glass: true },
  thin_film: { gamma: -0.002, ar_glass: false },
} as const
/** Installed nominal operating cell temperature, °C, by mounting (SSC: fixed open rack 45, fixed roof mount 49). */
export const PV_INOCT_C = { open_rack: 45, roof_mount: 49 } as const
/** PVWatts v5's published defaults (Dobos 2014 §3, Table 1): what "Use defaults" fills, with this name. */
export const PVWATTS_DEFAULTS = { source: 'PVWatts v5 defaults (Dobos 2014, NREL/TP-6A20-62641)', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1 } as const

// ── Cover transmittance (SSC lib_pv_incidence_modifier.cpp) ───────────────────────────────────────────────────────
const AOI_MIN = 0.5, AOI_MAX = 89.5
const N_GLASS = 1.526, L_GLASS = 0.002, K_GLASS = 4
const N_ARC = 1.3, L_ARC = L_GLASS * 0.01, K_ARC = 4
const D = Math.PI / 180

/** Fresnel transmittance with Bouguer absorption of one cover layer (Duffie & Beckman §5.3); returns [τ, θ₂ in degrees]. */
function transmittance(theta1Deg: number, nCover: number, nIn: number, k: number, l: number): [number, number] {
  const t1 = theta1Deg * D
  const t2 = Math.asin((nIn / nCover) * Math.sin(t1))
  const tr = 1 - 0.5 * (Math.sin(t2 - t1) ** 2 / Math.sin(t2 + t1) ** 2 + Math.tan(t2 - t1) ** 2 / Math.tan(t2 + t1) ** 2)
  return [tr * Math.exp((-k * l) / Math.cos(t2)), t2 / D]
}
function iamNonNorm(thetaDeg: number, ar: boolean): number {
  const th = Math.min(AOI_MAX, Math.max(AOI_MIN, thetaDeg))
  if (ar) {
    const [tc, t2] = transmittance(th, N_ARC, 1, K_ARC, L_ARC)
    return tc * transmittance(t2, N_GLASS, N_ARC, K_GLASS, L_GLASS)[0]
  }
  return transmittance(th, N_GLASS, 1, K_GLASS, L_GLASS)[0]
}
/** The cover's incidence angle modifier relative to normal incidence (SSC `iam`). */
export function pvIam(thetaDeg: number, ar: boolean): number {
  return iamNonNorm(thetaDeg, ar) / iamNonNorm(1, ar)
}

// ── Fuentes cell temperature (SSC lib_pvwatts.cpp pvwatts_celltemp) ────────────────────────────────────────────────
const BOLTZ = 0.00000005669, ABSORB = 0.83, EMMIS = 0.84, XLEN = 0.5, CAPO = 11000.0
export const PV_HEIGHT_M = 5.0

/** The Fuentes model's state for one array: construct once, call each hour in order. */
export class FuentesCellTemp {
  private readonly inoct: number
  private readonly cap: number
  private readonly convrt: number
  private readonly tgrat: number
  private tmodo = 293.15
  private suno = 0
  constructor(inoctC: number, private readonly height = PV_HEIGHT_M, private readonly dtimeH = 1) {
    const inoct = inoctC + 273.15
    this.inoct = inoct
    const windmd = 1.0
    const tave = (inoct + 293.15) / 2
    const denair = (0.003484 * 101325.0) / tave
    const visair = (0.24237e-6 * tave ** 0.76) / denair
    const conair = 2.1695e-4 * tave ** 0.84
    const reynld = (windmd * XLEN) / visair
    const hforce = (0.86 / reynld ** 0.5) * denair * windmd * 1007.0 / 0.71 ** 0.67
    const grashf = (((9.8 / tave) * (inoct - 293.15) * XLEN ** 3) / visair ** 2) * 0.5
    const hfree = (0.21 * (grashf * 0.71) ** 0.32 * conair) / XLEN
    const hconv = (hfree ** 3 + hforce ** 3) ** (1 / 3)
    const hgrnd = EMMIS * BOLTZ * (inoct ** 2 + 293.15 ** 2) * (inoct + 293.15)
    const backrt = (ABSORB * 800.0 - EMMIS * BOLTZ * (inoct ** 4 - 282.21 ** 4) - hconv * (inoct - 293.15)) / ((hgrnd + hconv) * (inoct - 293.15))
    let tgrnd = (inoct ** 4 - backrt * (inoct ** 4 - 293.15 ** 4)) ** 0.25
    if (tgrnd > inoct) tgrnd = inoct
    if (tgrnd < 293.15) tgrnd = 293.15
    this.tgrat = (tgrnd - 293.15) / (inoct - 293.15)
    this.convrt = (ABSORB * 800.0 - EMMIS * BOLTZ * (2.0 * inoct ** 4 - 282.21 ** 4 - tgrnd ** 4)) / (hconv * (inoct - 293.15))
    this.cap = inoct > 321.15 ? CAPO * (1.0 + (inoct - 321.15) / 12.0) : CAPO
  }
  /** Module temperature, °C, for an hour with `poa` W/m², air `ambC` °C and wind `windMs` m/s at 9.144 m (the weather's 10 m). */
  step(poa: number, windMs: number, ambC: number): number {
    if (!(poa > 0)) { this.tmodo = ambC + 273.15; this.suno = 0; return ambC }
    const tamb = ambC + 273.15
    const suun = poa * ABSORB
    const tsky = 0.68 * (0.0552 * tamb ** 1.5) + 0.32 * tamb
    const windmd = Math.max(0, windMs) * (this.height / 9.144) ** 0.2 + 0.0001
    let tmod = this.tmodo
    for (let j = 0; j <= 9; j++) {
      const tave = (tmod + tamb) / 2
      const denair = (0.003484 * 101325.0) / tave
      const visair = (0.24237e-6 * tave ** 0.76) / denair
      const conair = 2.1695e-4 * tave ** 0.84
      const reynld = (windmd * XLEN) / visair
      let hforce = (0.86 / reynld ** 0.5) * denair * windmd * 1007.0 / 0.71 ** 0.67
      if (reynld > 1.2e5) hforce = (0.0282 / reynld ** 0.2) * denair * windmd * 1007.0 / 0.71 ** 0.4
      const grashf = (((9.8 / tave) * Math.abs(tmod - tamb) * XLEN ** 3) / visair ** 2) * 0.5
      const hfree = (0.21 * (grashf * 0.71) ** 0.32 * conair) / XLEN
      const hconv = this.convrt * (hfree ** 3 + hforce ** 3) ** (1 / 3)
      const hsky = EMMIS * BOLTZ * (tmod ** 2 + tsky ** 2) * (tmod + tsky)
      const tgrnd = tamb + this.tgrat * (tmod - tamb)
      const hgrnd = EMMIS * BOLTZ * (tmod * tmod + tgrnd * tgrnd) * (tmod + tgrnd)
      const eigen = (-(hconv + hsky + hgrnd) / this.cap) * this.dtimeH * 3600.0
      const ex = eigen > -10.0 ? Math.exp(eigen) : 0
      tmod = this.tmodo * ex + ((1.0 - ex) * (hconv * tamb + hsky * tsky + hgrnd * tgrnd + this.suno + (suun - this.suno) / eigen) + suun - this.suno) / (hconv + hsky + hgrnd)
    }
    this.tmodo = tmod
    this.suno = suun
    return tmod - 273.15
  }
}

// ── DC and AC (SSC cmod_pvwattsv5.cpp powerout) ────────────────────────────────────────────────────────────────────
/** DC power, W, from the nameplate, the transmitted POA and the cell temperature, after the system losses. */
export function pvDcW(dcW0: number, gamma: number, tpoa: number, tcellC: number, lossesPct: number): number {
  return dcW0 * (1 + gamma * (tcellC - 25)) * (tpoa / 1000) * (1 - lossesPct / 100)
}
/** AC power, W: PVWatts' part-load inverter curve, clipped at the AC rating. */
export function pvAcW(dcW: number, dcW0: number, dcAc: number, invEffPct: number): number {
  const etanom = invEffPct / 100
  const acW0 = dcW0 / dcAc
  const plr = dcW / (acW0 / etanom)
  let ac = 0
  if (plr > 0) ac = dcW * ((-0.0162 * plr - 0.0059 / plr + 0.9858) * etanom) / 0.9637
  if (ac > acW0) ac = acW0
  return ac < 0 ? 0 : ac
}

export interface PvMissing { path: string; message: string }

export interface PvArrayResult {
  id: string
  label: string | null
  dc_kwp: number
  size_from: 'kwp' | 'area'
  tilt_deg: number
  azimuth_deg: number
  module_type: PvArray['module_type']
  mounting: PvArray['mounting']
  default_from: string | null
  /** Irradiation on the array's plane, kWh/m² a year (before the cover). */
  poa_kwh_m2: number
  dc_kwh: number
  ac_kwh: number
  /** AC by calendar month, kWh, January first (sums to `ac_kwh`). */
  monthly_ac_kwh: number[]
  /** Hourly: plane-of-array W/m², cell °C, DC W and AC W. */
  poa_w_m2: Float64Array
  tcell_c: Float64Array
  dc_w: Float64Array
  ac_w: Float64Array
}

export interface PvResults {
  method: string
  /** The plane-of-array irradiance's model, in words (the run's solar options). */
  irradiance: string
  arrays: PvArrayResult[]
  /** All arrays' AC, W, hour by hour, and its year, kWh. */
  ac_w: Float64Array
  ac_kwh: number
  not_modelled: string[]
}

/** Runs every array. Refuses, by path, a size stated neither or both ways. */
export function runPv(arrays: readonly PvArray[], weather: Weather, solar: SolarOptions, path = 'energy.pv.arrays'): { ok: true; pv: PvResults } | { ok: false; missing: PvMissing[] } {
  const missing: PvMissing[] = []
  const H = weather.hours.count
  const sized = arrays.map((a, i) => {
    const p = `${path}[${i}]`
    const byKwp = a.dc_kwp != null
    const byArea = a.area_m2 != null || a.module_efficiency != null
    if (byKwp && byArea) { missing.push({ path: p, message: 'state its size as kWp or as area and module efficiency, not both' }); return null }
    if (byKwp) return { kwp: a.dc_kwp!, from: 'kwp' as const }
    if (a.area_m2 == null) { missing.push({ path: `${p}.dc_kwp`, message: 'needs its size: kWp, or area and module efficiency' }); return null }
    if (a.module_efficiency == null) { missing.push({ path: `${p}.module_efficiency`, message: 'needs its module efficiency (with its area)' }); return null }
    return { kwp: a.area_m2 * a.module_efficiency, from: 'area' as const }  // STC 1,000 W/m²: kWp = m² × η × 1 kW/m²
  })
  if (missing.length) return { ok: false, missing }
  const total = new Float64Array(H)
  const out: PvArrayResult[] = arrays.map((a, i) => {
    const { kwp, from } = sized[i]!
    const dcW0 = kwp * 1000
    const mod = PV_MODULE[a.module_type]
    const irr = solarOnSurface(weather, a.azimuth_deg, a.tilt_deg, solar)
    const cell = new FuentesCellTemp(PV_INOCT_C[a.mounting])
    const poa = new Float64Array(H), tc = new Float64Array(H), dc = new Float64Array(H), ac = new Float64Array(H)
    const monthly = new Array(12).fill(0)
    let poaSum = 0, dcSum = 0, acSum = 0
    for (let h = 0; h < H; h++) {
      const g = irr.total[h]
      poa[h] = g
      const t = cell.step(g, weather.hours.wind_speed[h], weather.hours.dry_bulb[h])
      tc[h] = t
      if (!(g > 0)) continue
      let tpoa = g
      const cosT = irr.cos_incidence[h]
      const aoi = Math.acos(Math.min(1, Math.max(-1, cosT))) / D
      if (aoi > AOI_MIN && aoi < AOI_MAX) {
        tpoa = g - (1 - pvIam(aoi, mod.ar_glass)) * weather.hours.direct_normal[h] * cosT
        if (tpoa < 0) tpoa = 0
        if (tpoa > g) tpoa = g
      }
      const d = pvDcW(dcW0, mod.gamma, tpoa, t, a.system_losses_pct)
      const w = pvAcW(d, dcW0, a.dc_ac_ratio, a.inverter_efficiency_pct)
      dc[h] = d; ac[h] = w
      total[h] += w
      poaSum += g; dcSum += d; acSum += w
      monthly[weather.hours.month[h] - 1] += w / 1000
    }
    return {
      id: a.id, label: a.label ?? null, dc_kwp: kwp, size_from: from, tilt_deg: a.tilt_deg, azimuth_deg: a.azimuth_deg,
      module_type: a.module_type, mounting: a.mounting, default_from: a.default_from ?? null,
      poa_kwh_m2: poaSum / 1000, dc_kwh: dcSum / 1000, ac_kwh: acSum / 1000, monthly_ac_kwh: monthly,
      poa_w_m2: poa, tcell_c: tc, dc_w: dc, ac_w: ac,
    }
  })
  const sky = solar.sky === 'perez' ? 'Perez (1990) sky' : 'isotropic sky'
  return {
    ok: true,
    pv: {
      method: PV_METHOD,
      irradiance: `${sky}, ground albedo ${solar.albedo}, sun at ${solar.solar_time === 'apparent' ? 'apparent solar time' : 'clock time'} on the ${solar.sun_day === 'actual' ? 'actual day' : 'mid-month day'} (solar.ts), from the weather file's direct and diffuse`,
      arrays: out, ac_w: total, ac_kwh: out.reduce((s, a) => s + a.ac_kwh, 0), not_modelled: [...PV_NOT_MODELLED],
    },
  }
}
