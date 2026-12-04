/**
 * Brief 135: each room's moisture balance, its dehumidification and humidification, and the latent energy they take.
 *
 * Per zone, each step, the room air's humidity ratio x (kg water per kg dry air), as EnergyPlus's moisture
 * predictor-corrector writes it (Engineering Reference 25.2 §2.4 eq. 2.29; ZoneTempPredictorCorrector.cc, the
 * AnalyticalSolution branch of the humidity ratio correction):
 *
 *   ρ·V·M · dx/dt = Σ_i ṁ_i·(1 − ε_i)·(x_out − x) + G_people + G_sources − R_dehum + S_humid
 *
 *   ṁ_i     outdoor dry air coming in on each path, kg/s (the run's own flows: infiltration, vents, ventilation, windows)
 *   ε_i     the path's moisture (latent) recovery: an MVHR's stated recovery_latent_pct / 100; not stated, 0
 *   G       latent W ÷ h_g(θ_air), h_g = 2,500,940 + 1,858.95·θ J/kg (EnergyPlus PsyHgAirFnWTdb, which it divides latent
 *           gains by), plus stated sources in g/h
 *   M       the humidity capacity multiplier (EnergyPlus ZoneCapacitanceMultiplier:ResearchSpecial; its default 1)
 *   ρ       the room air at the hour's pressure, its temperature and humidity (EnergyPlus PsyRhoAirFnPbTdbW of the zone)
 *
 * Solved exactly over each step with the step's coefficients held: x_end = (x_0 − B/A)·e^(−A·Δt/C) + B/A, A = Σṁ(1−ε),
 * B = Σṁ(1−ε)·x_out + G, C = ρ·V·M (x_end = x_0 + B·Δt/C when A = 0). x is capped at saturation at the room's
 * temperature, as EnergyPlus caps it; what the cap takes is its own balance line ("condensed in the air").
 *
 * Dehumidification (in the hours the zone's cooling is available, as EnergyPlus's ideal loads humidistat):
 *   max_rh / max_w  the moisture removed R that holds x at the limit at the step's end, from the same exact solution:
 *                   R = B − A·(x_lim − x_0·e^(−k))/(1 − e^(−k)), k = A·Δt/C (R = B − C·(x_lim − x_0)/Δt when A = 0)
 *   shr             while the zone is cooled: latent = sensible cooling × (1/SHR − 1) (EnergyPlus
 *                   ConstantSensibleHeatRatio), never drying the room below x = 0
 * Humidification (in the hours the zone's heating is available): the moisture S that holds x at the RH floor.
 * Latent cooling (heating) W = R (S) × h_g(θ_air). EnergyPlus's ideal loads report it as supply flow × Δx × h_g at the
 * supply temperature, which is the room's when it only dehumidifies and lower (≤ 0.8 % less h_g at 13 °C) while it cools.
 *
 * RH = p_v / p_sat(θ_air), p_v = p·x / (0.621945 + x), p_sat by the Magnus form of airflow.ts humidityRatio (one
 * saturation pressure in the engine; EnergyPlus's own differs by about 0.2 % at 24 °C, stated).
 *
 * Not here (Brief 135 scope): moisture stored in surfaces (EMPD/HAMT), moisture between rooms (each room exchanges
 * with outdoor air only), and the room's humidity fed back into the sensible run (which keeps the outdoor humidity).
 */
import { humidityRatio, rhoAir } from './airflow'

export class MoistureError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`); this.name = 'MoistureError' }
}

/**
 * Latent heat given off by people, W per person, by activity: ASHRAE Handbook—Fundamentals (2017), Chapter 18 Table 1,
 * "Representative rates at which heat and moisture are given off by human beings in different states of activity",
 * adjusted M/F values, latent column, at 24 °C room dry bulb. Used only when the occupancy profile states no
 * `latent_w_per_person`, and labelled with the row.
 */
export const PEOPLE_LATENT_ASHRAE = {
  seated_theatre: { latent_w: 30, label: 'Seated at theatre' },
  seated_very_light_work: { latent_w: 45, label: 'Seated, very light work (offices, hotels, apartments)' },
  moderately_active_office: { latent_w: 55, label: 'Moderately active office work' },
  standing_light_work: { latent_w: 55, label: 'Standing, light work; walking (retail)' },
  walking_standing: { latent_w: 70, label: 'Walking, standing (bank)' },
  sedentary_restaurant: { latent_w: 80, label: 'Sedentary work (restaurant)' },
  light_bench_work: { latent_w: 140, label: 'Light bench work (factory)' },
  moderate_dancing: { latent_w: 160, label: 'Moderate dancing' },
  walking_light_machine_work: { latent_w: 185, label: 'Walking 4.8 km/h; light machine work' },
  heavy_work: { latent_w: 255, label: 'Bowling; heavy work' },
  heavy_machine_work: { latent_w: 285, label: 'Heavy machine work; lifting' },
  athletics: { latent_w: 315, label: 'Athletics (gymnasium)' },
} as const
export const PEOPLE_LATENT_SOURCE = 'ASHRAE Handbook—Fundamentals 2017 Ch. 18 Table 1 (adjusted M/F, latent, 24 °C)'
export const MOISTURE_METHOD = 'Moisture balance, EnergyPlus analytical solution (Engineering Reference §2.4)'
/** EnergyPlus's default humidity capacity multiplier (ZoneCapacitanceMultiplier:ResearchSpecial). */
export const CAPACITANCE_DEFAULT = { value: 1, source: 'EnergyPlus default (ZoneCapacitanceMultiplier:ResearchSpecial)' } as const
/** Hours above / below these RH are counted (Brief 135). */
export const RH_HIGH_PCT = 70
export const RH_LOW_PCT = 30

/** EnergyPlus PsyHgAirFnWTdb: the enthalpy of water vapour, J/kg, which latent W are divided by. */
export const hg = (t: number) => 2500940 + 1858.95 * t
/** Saturation vapour pressure, Pa (the Magnus form airflow.ts humidityRatio uses). */
export const pSat = (t: number) => 610.94 * Math.exp((17.625 * t) / (t + 243.04))
/** Humidity ratio at a relative humidity (0 to 1), temperature and pressure. */
export function wAtRh(t: number, rh: number, p: number): number { const pv = rh * pSat(t); return (0.621945 * pv) / (p - pv) }
/** Relative humidity, %, from the humidity ratio. */
export function rhPct(t: number, w: number, p: number): number { return (100 * ((p * w) / (0.621945 + w))) / pSat(t) }

export interface MoisturePath {
  /** The balance line it is shown on. */
  line: 'infiltration' | 'permanent_vents' | 'mechanical_ventilation' | 'weather_driven_air'
  /** The ventilation entry, for mechanical_ventilation. */
  id: string | null
  /** Outdoor air coming in each hour, kg/s. */
  kg_s: ArrayLike<number>
  /** Moisture recovery, 0 to 1. */
  recovery: number
}

export type Dehumidify = { kind: 'max_rh'; rh: number } | { kind: 'max_w'; w: number } | { kind: 'shr'; shr: number; sensible_cooling_w: ArrayLike<number> }

export interface MoistureInputs {
  hours: number
  steps_per_hour: number
  /** The outdoor humidity ratio between hours: held, or on a line from the hour before's (as the run's θ_e). */
  between: 'hold' | 'linear'
  volume_m3: number
  capacitance_multiplier: number
  pressure: ArrayLike<number>
  w_out: ArrayLike<number>
  /** The room air temperature each hour (the run's hourly mean), °C. */
  theta_air: ArrayLike<number>
  paths: MoisturePath[]
  /** People's latent heat each hour, W; null: none. */
  people_latent_w: ArrayLike<number> | null
  sources: { id: string; kg_s: ArrayLike<number> }[]
  dehumidify: Dehumidify | null
  /** 1 in the hours dehumidification may run. */
  dehumidify_hours: ArrayLike<number> | null
  humidify: { rh: number } | null
  humidify_hours: ArrayLike<number> | null
  /** Days the first day is run before the year, as the run's warm-up. */
  warmup_days: number
}

export interface MoistureLine {
  term: 'outdoor_air' | 'people' | 'source' | 'dehumidification' | 'humidification' | 'condensed_in_air' | 'storage'
  /** The path (infiltration, permanent_vents, mechanical_ventilation, weather_driven_air) for outdoor air. */
  path?: MoisturePath['line']
  /** The ventilation entry or source id. */
  id?: string | null
  /** kg of water into the room over the year (storage: the increase, shown negative as heat storage is). */
  kg: number
}

export interface MoistureRun {
  w: Float64Array
  rh_pct: Float64Array
  latent_cooling_w: Float64Array
  humidification_w: Float64Array
  lines: MoistureLine[]
  /** The largest hourly |Σ lines| over the year, kg. */
  closure_max_kg: number
}

export function runMoisture(inp: MoistureInputs): MoistureRun {
  const H = inp.hours, n = inp.steps_per_hour, dt = 3600 / n
  const V = inp.volume_m3, M = inp.capacitance_multiplier
  const w = new Float64Array(H), rh = new Float64Array(H), lat = new Float64Array(H), hum = new Float64Array(H)
  const P = inp.paths.length
  const pathKg = new Float64Array(P)
  const srcKg = new Float64Array(inp.sources.length)
  let peopleKg = 0, dehKg = 0, humKg = 0, condKg = 0, storeKg = 0, closureMax = 0
  let x = inp.w_out[0]
  const stepPath = new Float64Array(P)

  const runHour = (h: number, record: boolean) => {
    const t = inp.theta_air[h], p = inp.pressure[h]
    const hgT = hg(t)
    let A = 0
    for (let i = 0; i < P; i++) A += inp.paths[i].kg_s[h] * (1 - inp.paths[i].recovery)
    const gPeople = inp.people_latent_w ? inp.people_latent_w[h] / hgT : 0
    let gSrc = 0
    for (const s of inp.sources) gSrc += s.kg_s[h]
    const G = gPeople + gSrc
    const xSat = humidityRatio(t, p)
    const dOn = inp.dehumidify != null && (inp.dehumidify_hours == null || inp.dehumidify_hours[h] > 0)
    const hOn = inp.humidify != null && (inp.humidify_hours == null || inp.humidify_hours[h] > 0)
    const d = inp.dehumidify
    const xHi = !dOn || !d ? Infinity : d.kind === 'max_rh' ? wAtRh(t, d.rh, p) : d.kind === 'max_w' ? d.w : Infinity
    const xLo = hOn ? wAtRh(t, inp.humidify!.rh, p) : -Infinity
    const shrR = dOn && d && d.kind === 'shr' && d.sensible_cooling_w[h] > 0 ? (d.sensible_cooling_w[h] * (1 / d.shr - 1)) / hgT : 0
    const hp = h > 0 ? h - 1 : h
    let wSum = 0, hourR = 0, hourS = 0
    stepPath.fill(0)
    let hPeople = 0, hCond = 0, hStore = 0
    for (let s = 1; s <= n; s++) {
      const frac = s / n
      const xo = inp.between === 'linear' ? inp.w_out[hp] + (inp.w_out[h] - inp.w_out[hp]) * frac : inp.w_out[h]
      const C = rhoAir(p, t, x) * V * M
      const Bo = A * xo
      const k = (A * dt) / C, e = Math.exp(-k)
      // x at the step's end for a constant net source b (kg/s), and ∫x dt over the step.
      const end = (b: number) => (A > 0 ? (x - (Bo + b) / A) * e + (Bo + b) / A : x + ((Bo + b) * dt) / C)
      const integ = (b: number) => (A > 0 ? ((Bo + b) / A) * dt + (x - (Bo + b) / A) * (1 - e) * (C / A) : x * dt + (0.5 * (Bo + b) * dt * dt) / C)
      // The source that holds x at `lim` at the step's end.
      const hold = (lim: number) => (A > 0 ? A * (lim - x * e) / (1 - e) - Bo : (C * (lim - x)) / dt)
      let R = 0, S = 0
      let x1 = end(G)
      if (shrR > 0) {
        R = shrR
        x1 = end(G - R)
        if (x1 < 0) { R = G - hold(0); x1 = 0 }
      } else if (x1 > xHi) {
        R = G - hold(xHi); x1 = xHi
      }
      if (x1 < xLo) { S = hold(xLo) - (G - R); x1 = xLo }
      const net = G - R + S
      const ix = integ(net)
      let cond = 0
      if (x1 > xSat) { cond = C * (x1 - xSat); x1 = xSat }
      if (record) {
        for (let i = 0; i < P; i++) {
          const m = inp.paths[i].kg_s[h] * (1 - inp.paths[i].recovery)
          // Outdoor air: m·∫(x_out − x)dt, with x_out held over the step at its end value (as B is).
          stepPath[i] += m * (xo * dt - ix)
        }
        hPeople += gPeople * dt
        for (let j = 0; j < inp.sources.length; j++) srcKg[j] += inp.sources[j].kg_s[h] * dt
        hourR += R * dt; hourS += S * dt; hCond += cond; hStore += C * (x1 - x)
      }
      x = x1
      wSum += x
    }
    if (!record) return
    w[h] = wSum / n
    rh[h] = rhPct(t, w[h], p)
    lat[h] = (hourR / 3600) * hgT
    hum[h] = (hourS / 3600) * hgT
    let srcH = 0
    for (const s of inp.sources) srcH += s.kg_s[h] * dt * n
    let paths = 0
    for (let i = 0; i < P; i++) { pathKg[i] += stepPath[i]; paths += stepPath[i] }
    peopleKg += hPeople; dehKg += hourR; humKg += hourS; condKg += hCond; storeKg += hStore
    const resid = paths + hPeople + srcH - hourR + hourS - hCond - hStore
    closureMax = Math.max(closureMax, Math.abs(resid))
  }

  for (let d = 0; d < inp.warmup_days; d++) for (let h = 0; h < Math.min(24, H); h++) runHour(h, false)
  for (let h = 0; h < H; h++) runHour(h, true)

  const lines: MoistureLine[] = []
  inp.paths.forEach((pth, i) => lines.push({ term: 'outdoor_air', path: pth.line, id: pth.id, kg: pathKg[i] }))
  if (inp.people_latent_w) lines.push({ term: 'people', kg: peopleKg })
  inp.sources.forEach((s, j) => lines.push({ term: 'source', id: s.id, kg: srcKg[j] }))
  if (inp.dehumidify) lines.push({ term: 'dehumidification', kg: -dehKg })
  if (inp.humidify) lines.push({ term: 'humidification', kg: humKg })
  lines.push({ term: 'condensed_in_air', kg: -condKg })
  lines.push({ term: 'storage', kg: -storeKg })
  return { w, rh_pct: rh, latent_cooling_w: lat, humidification_w: hum, lines, closure_max_kg: closureMax }
}
