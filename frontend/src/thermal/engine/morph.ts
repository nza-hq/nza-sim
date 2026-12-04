/**
 * Brief 139: future weather by morphing a present-day hourly year with stated monthly change factors.
 *
 * Method: Belcher, S.E., Hacker, J.N. and Powell, D.S. (2005) "Constructing design weather data for future climates",
 * Building Serv. Eng. Res. Technol. 26(1) 49–61 ("shift and stretch"), the method behind CCWorldWeatherGen (Jentsch,
 * Bahaj and James 2008) and CIBSE TM49's future years. For month m, with <x>_m the month's mean over the file's hours:
 *
 *   dry bulb      dbt = dbt0 + ΔTEMP_m + α_m·(dbt0 − <dbt0>_m),  α_m = (ΔTMAX_m − ΔTMIN_m) / (<dbt0max>_m − <dbt0min>_m)
 *                 <dbt0max>_m, <dbt0min>_m: the month's mean daily maximum and minimum (Belcher's definition).
 *                 ΔTMAX and ΔTMIN not stated: α = 0, a pure shift.
 *   humidity      rh = rh0 + ΔRHUM_m (held to 0–100 %), rh0 from the file's own dry bulb and dew point (so no change gives
 *                 the file back); dew point from dbt and rh by inverting the Magnus saturation pressure the engine
 *                 already uses (Alduchov and Eskridge 1996, airflow.ts humidityRatio). The RH field is the file's RH + ΔRHUM.
 *   missing       an hour with an EPW missing code (wind 999, pressure 999999, cloud 99, RH 999) keeps it, unmorphed.
 *   pressure      p = p0 + 100·ΔMSLP_m (hPa stated)
 *   sun           global, diffuse and direct normal (and illuminance, fields 16–19) × f_m, f_m = 1 + Δsolar%/100, or
 *                 f_m = 1 + ΔDSWF_m/<ghr0>_m for a stated W/m² change. One factor on all three keeps the file's own
 *                 split, so ghr = dhr + dnr·cos z holds as it did. (CCWorldWeatherGen re-derives the diffuse from the
 *                 clearness index; that is not done here.)
 *   wind speed    ws = ws0·(1 + ΔWIND_m/100); direction unchanged
 *   cloud         c = c0 + ΔTCLW_m/10 (percentage points to tenths), held to 0–10; opaque ≤ total
 *   infrared      not in Belcher's method. NZA Sim's own stated step: IR = IR0·[ε(dp,N)·T⁴]/[ε(dp0,N0)·T0⁴] with ε
 *                 Clark and Allen's sky emissivity, the one EnergyPlus uses where the file has none (outsideConvection.ts
 *                 skyInfrared); a missing IR stays missing, so both engines estimate it from the morphed hour.
 *
 * A factor not stated leaves its variable as in the file (ΔRHUM not stated keeps rh; the dew point still follows the new
 * dry bulb), and the notes say so. Precipitation, wind direction, present weather, extraterrestrial radiation, ground
 * temperatures in the header and the other fields are kept as in the file. No climate numbers live here: every change
 * factor is the person's, from a source they name.
 *
 * The output is EPW text: the original file with the morphed fields replaced in each row (2 decimals for temperatures,
 * 1 for the rest). The run reads it through parseEpw and EnergyPlus is given the same text, so the two cannot see
 * different weather.
 */
import { ENGINE_CONSTANTS as K } from './constants'
import { parseEpw } from './epw'
import type { Weather } from './types'

/** One month's stated changes (future minus baseline). Only the mean dry bulb change is required. */
export interface MonthFactors {
  /** ΔTEMP, K: change in the month's mean dry bulb. */
  dt_mean_k: number
  /** ΔTMAX, ΔTMIN, K: change in the month's mean daily maximum and minimum. Both or neither. */
  dt_max_k?: number | null
  dt_min_k?: number | null
  /** ΔRHUM, percentage points of relative humidity. */
  rh_points?: number | null
  /** Change in solar radiation, % (stretch) ... */
  solar_pct?: number | null
  /** ... or W/m² change in the month's mean global horizontal (Belcher's ΔDSWF). Not both. */
  solar_wm2?: number | null
  /** ΔWIND, % change in mean wind speed. */
  wind_pct?: number | null
  /** ΔTCLW, percentage points of total cloud cover. */
  cloud_points?: number | null
  /** ΔMSLP, hPa. */
  pressure_hpa?: number | null
}

/** Stated change factors, named by where they come from. */
export interface ChangeFactors {
  /** Who published them, e.g. "UKCP18 probabilistic projections (Met Office, OGL v3)". */
  source: string
  /** e.g. "RCP8.5, 50th percentile". */
  scenario: string
  /** e.g. "2050s (2040–2069) against 1981–2010". */
  period: string
  /** Twelve months, January first. */
  months: MonthFactors[]
}

export const MORPH_METHOD = 'Belcher, Hacker & Powell (2005) shift and stretch'

export class MorphError extends Error {
  constructor(message: string, readonly path: string) {
    super(`${path}: ${message}`)
    this.name = 'MorphError'
  }
}

const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Refusals, named by path; nothing is filled in. */
export function checkFactors(f: ChangeFactors): void {
  for (const k of ['source', 'scenario', 'period'] as const) if (!f[k] || !String(f[k]).trim()) throw new MorphError('required: say where the change factors come from', k)
  if (!Array.isArray(f.months) || f.months.length !== 12) throw new MorphError(`twelve months are needed, found ${Array.isArray(f.months) ? f.months.length : 0}`, 'months')
  f.months.forEach((m, i) => {
    const p = `months[${i}]`
    const opt = (k: keyof MonthFactors) => { const v = m[k]; if (v != null && !Number.isFinite(v)) throw new MorphError('not a number', `${p}.${k}`) }
    if (m.dt_mean_k == null || !Number.isFinite(m.dt_mean_k)) throw new MorphError(`required: ${MONTH[i]}'s mean temperature change`, `${p}.dt_mean_k`)
    ;(['dt_max_k', 'dt_min_k', 'rh_points', 'solar_pct', 'solar_wm2', 'wind_pct', 'cloud_points', 'pressure_hpa'] as const).forEach(opt)
    if ((m.dt_max_k == null) !== (m.dt_min_k == null)) throw new MorphError('state both the maximum and the minimum change, or neither', `${p}.${m.dt_max_k == null ? 'dt_max_k' : 'dt_min_k'}`)
    if (m.solar_pct != null && m.solar_wm2 != null) throw new MorphError('state the solar change in % or in W/m², not both', `${p}.solar_wm2`)
    if (m.solar_pct != null && m.solar_pct <= -100) throw new MorphError('a change of −100 % or less leaves no sun', `${p}.solar_pct`)
    if (m.wind_pct != null && m.wind_pct <= -100) throw new MorphError('a change of −100 % or less leaves no wind', `${p}.wind_pct`)
  })
}

/** Magnus saturation vapour pressure over water, Pa (as airflow.ts humidityRatio). */
export const saturationPa = (t: number) => 610.94 * Math.exp((17.625 * t) / (t + 243.04))
/** Dew point, °C, from dry bulb and relative humidity (%): the exact inverse of saturationPa. */
export function dewPointOf(dbt: number, rh: number): number {
  const g = Math.log(Math.max(rh, 0.01) / 100) + (17.625 * dbt) / (dbt + 243.04)
  return (243.04 * g) / (17.625 - g)
}
/** Relative humidity, %, from dry bulb and dew point (the same Magnus). */
export const rhOf = (dbt: number, dp: number) => (100 * saturationPa(dp)) / saturationPa(dbt)
/** Clark and Allen sky emissivity × T⁴ (the part of EnergyPlus's sky infrared that moves with the hour). */
const clarkAllen = (dbt: number, dp: number, n: number) => {
  const c = n >= 0 && n <= 10 ? n : 0
  return (K.clark_allen_a + K.clark_allen_b * Math.log((dp + 273.15) / 273)) * (1 + K.clark_allen_n1 * c + K.clark_allen_n2 * c * c + K.clark_allen_n3 * c * c * c) * Math.pow(dbt + 273.15, 4)
}

/** Per month, what the morph worked from (shown in tests and the referee). */
export interface MonthStats { mean_c: number; mean_daily_max_c: number; mean_daily_min_c: number; alpha: number; solar_factor: number; mean_ghr_wh: number }

export interface Morphed {
  /** Unrounded morphed hourly values. */
  hours: {
    dry_bulb: Float64Array; relative_humidity: Float64Array; dew_point: Float64Array; pressure: Float64Array
    solar_factor: Float64Array; wind_speed: Float64Array; total_sky_cover: Float64Array; opaque_sky_cover: Float64Array
    horizontal_infrared: Float64Array
    /** The relative humidity the dew point is worked from: the file's own dry bulb and dew point (Magnus) + ΔRHUM. */
    rh_for_dew_point: Float64Array
  }
  months: MonthStats[]
  /** Mean change in sky infrared over the hours the file gives it, %; null when the file gives none. */
  sky_ir_change_pct: number | null
  /** What was changed and how, and what was kept, in words. */
  notes: string[]
}

/**
 * EPW missing-value codes (EnergyPlus Auxiliary Programs, EPW data dictionary): EnergyPlus treats these as missing and
 * fills them itself. A missing hour is never morphed: its field is written back exactly as in the file, so EnergyPlus
 * (and NZA Sim's parser) still read it as missing.
 */
const MISSING = { dry_bulb: 99.9, relative_humidity: 999, dew_point: 99.9, pressure: 999999, wind_speed: 999, sky_cover: 99 }
const missingRh = (v: number) => !(v >= 0 && v <= 100)

/** The month statistics of a parsed year: mean, mean daily max and min, mean global horizontal. */
export function monthStats(w: Weather): Omit<MonthStats, 'alpha' | 'solar_factor'>[] {
  const h = w.hours
  const sum = new Float64Array(12), cnt = new Float64Array(12), ghr = new Float64Array(12)
  const dmax = new Float64Array(12), dmin = new Float64Array(12), days = new Float64Array(12)
  let i = 0
  while (i < h.count) {
    const m = h.month[i] - 1, d = h.day[i]
    let hi = -Infinity, lo = Infinity
    while (i < h.count && h.month[i] - 1 === m && h.day[i] === d) {
      const t = h.dry_bulb[i]
      sum[m] += t; cnt[m]++; ghr[m] += h.global_horizontal[i]
      if (t > hi) hi = t
      if (t < lo) lo = t
      i++
    }
    dmax[m] += hi; dmin[m] += lo; days[m]++
  }
  return Array.from({ length: 12 }, (_, m) => {
    if (!cnt[m]) throw new MorphError(`the weather file has no hours in ${MONTH[m]}`, 'weather')
    return { mean_c: sum[m] / cnt[m], mean_daily_max_c: dmax[m] / days[m], mean_daily_min_c: dmin[m] / days[m], mean_ghr_wh: ghr[m] / cnt[m] }
  })
}

/** Morphs a parsed year (unrounded). Refuses missing-value codes in the fields it changes, by EPW line. */
export function morphWeather(w: Weather, f: ChangeFactors): Morphed {
  checkFactors(f)
  const h = w.hours, n = h.count
  for (let i = 0; i < n; i++) {
    const line = i + 9
    if (h.dry_bulb[i] >= MISSING.dry_bulb) throw new MorphError(`EPW line ${line}: the dry bulb is missing (99.9); morphing needs every hour`, 'weather')
    if (h.dew_point[i] >= MISSING.dew_point && missingRh(h.relative_humidity[i])) throw new MorphError(`EPW line ${line}: both the dew point and the relative humidity are missing; morphing needs the humidity of every hour`, 'weather')
  }
  const base = monthStats(w)
  const months: MonthStats[] = base.map((b, m) => {
    const fm = f.months[m]
    const range = b.mean_daily_max_c - b.mean_daily_min_c
    if (fm.dt_max_k != null && !(range > 0)) throw new MorphError(`${MONTH[m]} has no daily range to stretch`, `months[${m}].dt_max_k`)
    const alpha = fm.dt_max_k != null ? (fm.dt_max_k - fm.dt_min_k!) / range : 0
    let solar_factor = 1
    if (fm.solar_pct != null) solar_factor = 1 + fm.solar_pct / 100
    else if (fm.solar_wm2 != null) {
      if (!(b.mean_ghr_wh > 0)) throw new MorphError(`${MONTH[m]} has no sun in the file to stretch`, `months[${m}].solar_wm2`)
      solar_factor = 1 + fm.solar_wm2 / b.mean_ghr_wh
      if (!(solar_factor > 0)) throw new MorphError('the change leaves no sun', `months[${m}].solar_wm2`)
    }
    return { ...b, alpha, solar_factor }
  })
  const out: Morphed['hours'] = {
    dry_bulb: new Float64Array(n), relative_humidity: new Float64Array(n), dew_point: new Float64Array(n), pressure: new Float64Array(n),
    solar_factor: new Float64Array(n), wind_speed: new Float64Array(n), total_sky_cover: new Float64Array(n), opaque_sky_cover: new Float64Array(n),
    horizontal_infrared: new Float64Array(n), rh_for_dew_point: new Float64Array(n),
  }
  let ir0Sum = 0, ir1Sum = 0
  for (let i = 0; i < n; i++) {
    const m = h.month[i] - 1, fm = f.months[m], s = months[m]
    const t0 = h.dry_bulb[i]
    const t = t0 + fm.dt_mean_k + s.alpha * (t0 - s.mean_c)
    const d = fm.rh_points ?? 0
    const held = (v: number) => (d === 0 ? v : Math.min(100, Math.max(0, v + d)))
    // The humidity carried is the file's own: base RH from its dry bulb and dew point (the dew point is what EnergyPlus
    // and the run read), so a morph with no changes gives the file back. A missing dew point falls back to the RH field.
    const dp0 = h.dew_point[i]
    const rhBase = dp0 < MISSING.dew_point ? rhOf(t0, dp0) : h.relative_humidity[i]
    out.rh_for_dew_point[i] = held(rhBase)
    out.dew_point[i] = t === t0 && d === 0 && dp0 < MISSING.dew_point ? dp0 : dewPointOf(t, out.rh_for_dew_point[i])
    // The RH field: the file's own value shifted (a missing one stays missing).
    out.relative_humidity[i] = missingRh(h.relative_humidity[i]) ? h.relative_humidity[i] : held(h.relative_humidity[i])
    out.dry_bulb[i] = t
    out.pressure[i] = h.pressure[i] >= MISSING.pressure ? h.pressure[i] : h.pressure[i] + 100 * (fm.pressure_hpa ?? 0)
    out.solar_factor[i] = s.solar_factor
    out.wind_speed[i] = h.wind_speed[i] >= MISSING.wind_speed ? h.wind_speed[i] : h.wind_speed[i] * (1 + (fm.wind_pct ?? 0) / 100)
    const cloudMissing = h.total_sky_cover[i] >= MISSING.sky_cover || h.opaque_sky_cover[i] >= MISSING.sky_cover
    if (fm.cloud_points != null && !cloudMissing) {
      const tc = Math.min(10, Math.max(0, h.total_sky_cover[i] + fm.cloud_points / 10))
      out.total_sky_cover[i] = tc
      out.opaque_sky_cover[i] = Math.min(tc, Math.max(0, h.opaque_sky_cover[i] + fm.cloud_points / 10))
    } else { out.total_sky_cover[i] = h.total_sky_cover[i]; out.opaque_sky_cover[i] = h.opaque_sky_cover[i] }
    const ir0 = h.horizontal_infrared ? h.horizontal_infrared[i] : NaN
    out.horizontal_infrared[i] = Number.isFinite(ir0)
      ? ir0 * clarkAllen(t, out.dew_point[i], out.opaque_sky_cover[i]) / clarkAllen(t0, dp0 < MISSING.dew_point ? dp0 : dewPointOf(t0, rhBase), h.opaque_sky_cover[i])
      : NaN
    if (Number.isFinite(ir0)) { ir0Sum += ir0; ir1Sum += out.horizontal_infrared[i] }
  }
  const sky_ir_change_pct = ir0Sum > 0 ? 100 * (ir1Sum / ir0Sum - 1) : null
  const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`
  const any = (k: keyof MonthFactors) => f.months.some((m) => m[k] != null)
  const notes = [
    `Method: ${MORPH_METHOD}. Change factors: ${f.source}; ${f.scenario}; ${f.period} (as stated).`,
    any('dt_max_k') ? 'Dry bulb: shifted by the mean change and stretched by the change in daily range.' : 'Dry bulb: shifted by the mean change only (no maximum and minimum changes stated, so the daily range is as in the file).',
    any('rh_points') ? 'Relative humidity: shifted by the stated change (held to 0–100 %); the dew point is worked out at the new dry bulb from the file\'s own humidity (its dry bulb and dew point) shifted by the same change.' : 'Relative humidity: no change stated; the dew point is worked out at the new dry bulb from the file\'s own humidity (its dry bulb and dew point).',
    any('solar_pct') || any('solar_wm2') ? 'Sun: global, diffuse and direct stretched by one factor a month, keeping the file\'s split.' : 'Sun: no change stated, as in the file.',
    any('wind_pct') ? 'Wind speed: stretched by the stated change; direction as in the file.' : 'Wind: no change stated, as in the file.',
    any('cloud_points') ? 'Cloud cover: shifted by the stated change.' : 'Cloud cover: no change stated, as in the file.',
    any('pressure_hpa') ? 'Pressure: shifted by the stated change.' : 'Pressure: no change stated, as in the file.',
    sky_ir_change_pct == null
      ? 'Sky infrared: the file gives none, so both the run and EnergyPlus estimate it from the morphed hour (Clark and Allen).'
      : `Sky infrared: ${signed(sky_ir_change_pct)} % mean on these change factors: the file's value scaled by the change in Clark and Allen's sky (EnergyPlus's own) between the file's hour and the morphed hour. This step is NZA Sim's, not part of the morphing method.`,
    'Missing hours in the file (EPW missing codes) are kept as missing, for EnergyPlus and the run to fill as they always do.',
    'Kept as in the file: rain, wind direction, present weather, ground temperatures in the header (the run and EnergyPlus take the ground from the morphed year\'s mean dry bulb).',
  ]
  return { hours: out, months, notes, sky_ir_change_pct }
}

const fx = (v: number, d: number) => { const s = v.toFixed(d); return s === `-${(0).toFixed(d)}` ? (0).toFixed(d) : s }
const clean = (s: string) => s.replace(/[,\r\n]+/g, ';').trim()

/**
 * Morphs an EPW's bytes. Returns the morphed EPW text (the original rows, morphed fields replaced) and the morph's
 * own record. The text is what both the run (through parseEpw) and EnergyPlus read.
 */
export async function morphEpw(bytes: Uint8Array, f: ChangeFactors): Promise<{ text: string; morph: Morphed; label: string }> {
  const w = await parseEpw(bytes)
  const morph = morphWeather(w, f)
  const text = new TextDecoder('latin1').decode(bytes)
  const eol = /\r\n/.test(text) ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  const label = `${f.source.trim()}, ${f.scenario.trim()}, ${f.period.trim()}`
  if (/^COMMENTS 2/i.test(lines[6] ?? '')) lines[6] = `COMMENTS 2,Morphed by NZA Sim (${MORPH_METHOD}) with change factors: ${clean(f.source)}; ${clean(f.scenario)}; ${clean(f.period)}`
  const o = morph.hours
  for (let i = 0; i < w.hours.count; i++) {
    const p = lines[i + 8].split(',')
    const sf = o.solar_factor[i]
    p[6] = fx(o.dry_bulb[i], 2)
    // The dew point written is worked from the written (rounded) dry bulb, so the row is consistent in itself.
    const dbtW = Number(p[6])
    p[7] = fx(o.dew_point[i] === w.hours.dew_point[i] && dbtW === w.hours.dry_bulb[i] ? o.dew_point[i] : dewPointOf(dbtW, o.rh_for_dew_point[i]), 2)
    if (o.relative_humidity[i] !== w.hours.relative_humidity[i]) p[8] = fx(o.relative_humidity[i], 1)
    if (o.pressure[i] !== w.hours.pressure[i]) p[9] = fx(o.pressure[i], 0)
    if (Number.isFinite(o.horizontal_infrared[i]) && o.horizontal_infrared[i] !== w.hours.horizontal_infrared?.[i]) p[12] = fx(o.horizontal_infrared[i], 1)
    if (sf !== 1) for (const k of [13, 14, 15, 16, 17, 18, 19]) {
      const v = Number(p[k])
      // Illuminance and zenith luminance may carry missing codes (999999, 9999); those stay as they are.
      if (Number.isFinite(v) && v >= 0 && !((k >= 16 && v >= 999900) || (k === 19 && v >= 9999) || (k <= 15 && v >= 9999))) p[k] = fx(v * sf, 1)
    }
    if (o.wind_speed[i] !== w.hours.wind_speed[i]) p[21] = fx(o.wind_speed[i], 2)
    if (o.total_sky_cover[i] !== w.hours.total_sky_cover[i] || o.opaque_sky_cover[i] !== w.hours.opaque_sky_cover[i]) { p[22] = fx(o.total_sky_cover[i], 1); p[23] = fx(o.opaque_sky_cover[i], 1) }
    lines[i + 8] = p.join(',')
  }
  return { text: lines.join(eol) + eol, morph, label }
}
