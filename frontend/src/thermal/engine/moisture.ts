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
 * RH = p_v / p_sat(θ_air), p_v = p·x / (0.621945 + x). p_sat is ASHRAE's (Hyland and Wexler 1983, Fundamentals 2017
 * Ch. 1 eqs. 5 and 6), as EnergyPlus's PsyPsatFnTemp. The outdoor humidity ratio is EnergyPlus's: from the weather's dry
 * bulb, relative humidity and pressure, each read between hours as the run's outdoor temperature is (referee, Brief 135:
 * the engine's other outdoor humidity ratio, airflow.ts humidityRatio from the dew point by Magnus, runs about 6e-5 kg/kg
 * high at Golden and left humidification 9 % short; the sensible run keeps it, unchanged, stated as an open item).
 *
 * Not here (Brief 135 scope): moisture stored in surfaces (EMPD/HAMT), moisture between rooms (each room exchanges
 * with outdoor air only), and the room's humidity fed back into the sensible run (which keeps the outdoor humidity).
 */
import { rhoAir } from './airflow'
import type { ZoneMoistureResults } from './results'
import type { Weather } from './types'
import type { ModelDocument } from '../schema/model'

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
/** Saturation vapour pressure over water (t ≥ 0 °C) or ice, Pa: ASHRAE Fundamentals 2017 Ch. 1 eqs. 5–6 (Hyland–Wexler). */
export function pSat(t: number): number {
  const T = t + 273.15
  if (t >= 0) return Math.exp(-5.8002206e3 / T + 1.3914993 - 4.8640239e-2 * T + 4.1764768e-5 * T * T - 1.4452093e-8 * T * T * T + 6.5459673 * Math.log(T))
  return Math.exp(-5.6745359e3 / T + 6.3925247 - 9.677843e-3 * T + 6.2215701e-7 * T * T + 2.0747825e-9 * T ** 3 - 9.484024e-13 * T ** 4 + 4.1635019 * Math.log(T))
}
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
  /** The weather's outdoor dry bulb (°C) and relative humidity (%) each hour; the humidity ratio is worked out from them and `pressure`. */
  outdoor: { dry_bulb: ArrayLike<number>; rh_pct: ArrayLike<number> }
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
  /**
   * The cooling coil: in each hour the room is cooled, its sensible cooling is supplied as air leaving the coil at
   * `supply_c`, at most saturated there (EnergyPlus's ideal loads: the flow for the sensible load at its minimum supply
   * temperature, and supply humidity never above saturation at it). Null: cooling does not touch the room's moisture.
   */
  coil: { supply_c: number; sensible_cooling_w: ArrayLike<number> } | null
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
  const O = inp.outdoor
  let x = wAtRh(O.dry_bulb[0], O.rh_pct[0] / 100, inp.pressure[0])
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
    const xSat = wAtRh(t, 1, p)
    const dOn = inp.dehumidify != null && (inp.dehumidify_hours == null || inp.dehumidify_hours[h] > 0)
    const hOn = inp.humidify != null && (inp.humidify_hours == null || inp.humidify_hours[h] > 0)
    const d = inp.dehumidify
    const xHi = !dOn || !d ? Infinity : d.kind === 'max_rh' ? wAtRh(t, d.rh, p) : d.kind === 'max_w' ? d.w : Infinity
    const xLo = hOn ? wAtRh(t, inp.humidify!.rh, p) : -Infinity
    const shrR = dOn && d && d.kind === 'shr' && d.sensible_cooling_w[h] > 0 ? (d.sensible_cooling_w[h] * (1 / d.shr - 1)) / hgT : 0
    const hp = h > 0 ? h - 1 : h
    // The coil's supply air: flow for the hour's sensible cooling at the supply temperature, and its saturated humidity.
    const cq = inp.coil && inp.coil.sensible_cooling_w[h] > 0 && t > inp.coil.supply_c ? inp.coil.sensible_cooling_w[h] : 0
    const xs = cq > 0 ? wAtRh(inp.coil!.supply_c, 1, p) : 0
    let wSum = 0, hourR = 0, hourS = 0
    stepPath.fill(0)
    let hPeople = 0, hCond = 0, hStore = 0
    for (let s = 1; s <= n; s++) {
      const frac = s / n
      // EnergyPlus: the dry bulb, RH and pressure are read between hours, then the humidity ratio from them.
      const lin = (a: ArrayLike<number>) => (inp.between === 'linear' ? a[hp] + (a[h] - a[hp]) * frac : a[h])
      const xo = wAtRh(lin(O.dry_bulb), lin(O.rh_pct) / 100, lin(inp.pressure))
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
      if (cq > 0 && x > xs) {
        // EnergyPlus: supply humidity = min(what the control asks, saturation at the supply temperature); the coil dries
        // the room whenever that takes more out. Its end point as a path ṁ_s·(x_s − x), held as an equivalent constant R.
        const ms = cq / ((1004.84 + 1858.95 * x) * (t - inp.coil!.supply_c))
        const A2 = A + ms, B2 = Bo + ms * xs + G, e2 = Math.exp(-(A2 * dt) / C)
        const x1c = (x - B2 / A2) * e2 + B2 / A2
        if (x1c < x1) { R = G - hold(x1c); x1 = x1c }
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

// ── One zone's balance from the document and the run (called by model.ts) ─────────────────────────────────────────

export interface ZoneMoistureArgs {
  doc: ModelDocument
  zi: number
  weather: Weather
  steps_per_hour: number
  between: 'hold' | 'linear'
  warmup_days: number
  /** The run's room air temperature and sensible cooling, each hour. */
  theta_air: ArrayLike<number>
  cooling_w: ArrayLike<number>
  /** The outdoor air paths the thermal run used (built in model.ts from the same conductances and flows). */
  paths: MoisturePath[]
  /** The zone's people (× occupancy rate) and presence, from gains.ts; null: no occupancy in this run. */
  occupancy: { people: number; presence: ArrayLike<number> } | null
  /** Whether the run had internal gains (people) at all. */
  gains_on: boolean
  /** Each hour's setpoints (NaN: off) and hours in use, from zoneSetpointHours; null: the zone's fixed setpoints, all hours. */
  setpoint_hours: { hourly: { heat_c: ArrayLike<number>; cool_c: ArrayLike<number> }; in_use: ArrayLike<number> } | null
  /** A document schedule's hourly fraction (pumps.ts scheduleFractions). */
  schedule: (ref: string, path: string) => Float64Array
}

/** Brief 135: the zone's moisture result, or null when it states no `moisture`. Refusals are MoistureErrors, by path. */
export function zoneMoisture(a: ZoneMoistureArgs): ZoneMoistureResults | null {
  const zone = a.doc.zones[a.zi]
  const mo = zone.moisture
  if (!mo) return null
  const zp = `zones[${a.zi}].moisture`
  const H = a.weather.hours.count
  const assumes: string[] = [
    'moisture is exchanged with outdoor air only (not between rooms) and not stored in surfaces',
    'the sensible run keeps the outdoor humidity for air density and window films (no feedback)',
  ]
  // People.
  let people: ZoneMoistureResults['people'] = null
  let peopleW: Float64Array | null = null
  const occRef = zone.profile_refs.occupancy
  const act = mo.people_activity ?? null
  if (act != null && !(act in PEOPLE_LATENT_ASHRAE)) throw new MoistureError(`unknown activity "${act}" (${Object.keys(PEOPLE_LATENT_ASHRAE).join(', ')})`, `${zp}.people_activity`)
  if (occRef != null) {
    const pi = a.doc.profiles.findIndex((p) => p.id === occRef && p.kind === 'occupancy')
    const prof = pi >= 0 ? (a.doc.profiles[pi] as Extract<ModelDocument['profiles'][number], { kind: 'occupancy' }>) : null
    const stated = prof?.latent_w_per_person ?? null
    if (stated != null && act != null) throw new MoistureError(`the occupancy profile states ${stated} W latent per person and the room an activity: keep one`, `${zp}.people_activity`)
    if (stated == null && act == null) throw new MoistureError('required: the people\'s latent heat, as latent_w_per_person on the occupancy profile or an activity here', pi >= 0 ? `profiles[${pi}].latent_w_per_person` : `${zp}.people_activity`)
    if (stated != null && !(stated >= 0)) throw new MoistureError('must be ≥ 0', `profiles[${pi}].latent_w_per_person`)
    const row = act != null ? PEOPLE_LATENT_ASHRAE[act as keyof typeof PEOPLE_LATENT_ASHRAE] : null
    const L = stated ?? row!.latent_w
    people = { latent_w_per_person: L, source: stated != null ? `stated on occupancy profile "${occRef}"` : `${PEOPLE_LATENT_SOURCE}: ${row!.label}` }
    if (a.occupancy) {
      peopleW = new Float64Array(H)
      for (let h = 0; h < H; h++) peopleW[h] = a.occupancy.people * a.occupancy.presence[h] * L
    } else if (!a.gains_on) {
      assumes.push('this run has no internal gains, so no people moisture')
      people = null
    }
  } else if (act != null) {
    throw new MoistureError('the room has no occupancy profile, so no people to give off moisture', `${zp}.people_activity`)
  }
  // Sources.
  const sources = mo.sources.map((s, j) => {
    const kg = new Float64Array(H)
    const f = s.schedule_ref != null ? a.schedule(s.schedule_ref, `${zp}.sources[${j}].schedule_ref`) : null
    for (let h = 0; h < H; h++) kg[h] = (s.g_per_h / 1000 / 3600) * (f ? f[h] : 1)
    return { id: s.id, kg_s: kg }
  })
  // Capacitance.
  const cm = mo.capacitance_multiplier ?? null
  if (cm != null && !(cm > 0)) throw new MoistureError('must be above 0', `${zp}.capacitance_multiplier`)
  const capacitance = cm == null ? { value: CAPACITANCE_DEFAULT.value, source: CAPACITANCE_DEFAULT.source } : { value: cm, source: 'stated' }
  // Dehumidification and humidification, in the cooling (heating) hours.
  const sh = a.setpoint_hours
  const hoursOf = (k: 'heat_c' | 'cool_c') => {
    if (!sh) return null
    const out = new Float64Array(H)
    for (let h = 0; h < H; h++) out[h] = Number.isNaN(sh.hourly[k][h]) ? 0 : 1
    return out
  }
  let dehum: Dehumidify | null = null, dehumLabel: string | null = null
  const d = mo.dehumidify
  if (d) {
    if (zone.setpoints.cool_c == null) throw new MoistureError('dehumidification runs in the room\'s cooling hours, and the room has no cooling setpoint', `${zp}.dehumidify`)
    if (d.control === 'adp') throw new MoistureError('a coil at an apparatus dew point and bypass factor is not modelled: state the cooling coil\'s supply air temperature (cooling_coil_supply_c, the air leaving it at most saturated), with a maximum RH, a maximum humidity ratio or a sensible heat ratio if wanted', `${zp}.dehumidify.control`)
    if (d.control === 'max_rh') {
      if (!(d.max_rh_pct > 0 && d.max_rh_pct <= 100)) throw new MoistureError('must be above 0 and at most 100', `${zp}.dehumidify.max_rh_pct`)
      dehum = { kind: 'max_rh', rh: d.max_rh_pct / 100 }; dehumLabel = `held at or below ${d.max_rh_pct} % RH in the cooling hours (humidistat, as EnergyPlus's ideal loads)`
    } else if (d.control === 'max_w') {
      if (!(d.max_w_kg_per_kg > 0)) throw new MoistureError('must be above 0', `${zp}.dehumidify.max_w_kg_per_kg`)
      dehum = { kind: 'max_w', w: d.max_w_kg_per_kg }; dehumLabel = `held at or below ${d.max_w_kg_per_kg} kg/kg in the cooling hours`
    } else {
      if (!(d.shr > 0 && d.shr <= 1)) throw new MoistureError('must be above 0 and at most 1', `${zp}.dehumidify.shr`)
      dehum = { kind: 'shr', shr: d.shr, sensible_cooling_w: a.cooling_w }; dehumLabel = `latent = sensible cooling × (1/${d.shr} − 1) while cooling (constant sensible heat ratio, as EnergyPlus's)`
    }
  }
  let humid: { rh: number } | null = null, humidLabel: string | null = null
  if (mo.humidify) {
    const r = mo.humidify.min_rh_pct
    if (zone.setpoints.heat_c == null) throw new MoistureError('humidification runs in the room\'s heating hours, and the room has no heating setpoint', `${zp}.humidify`)
    if (!(r > 0 && r < 100)) throw new MoistureError('must be above 0 and below 100', `${zp}.humidify.min_rh_pct`)
    if (d?.control === 'max_rh' && !(r < d.max_rh_pct)) throw new MoistureError('must be below the dehumidification RH', `${zp}.humidify.min_rh_pct`)
    humid = { rh: r / 100 }; humidLabel = `held at or above ${r} % RH in the heating hours; served by the room's heating systems at their efficiency`
    assumes.push('humidification is served by the room\'s heating systems at their efficiency (a humidifier\'s own efficiency is not modelled)')
  }
  // The cooling coil's leaving air temperature: while cooled, the room's supply air is at most saturated at it.
  const cs = mo.cooling_coil_supply_c ?? null
  let coil: MoistureInputs['coil'] = null
  if (cs != null) {
    if (zone.setpoints.cool_c == null) throw new MoistureError('a cooling coil temperature is for a cooled room, and the room has no cooling setpoint', `${zp}.cooling_coil_supply_c`)
    if (!(cs < zone.setpoints.cool_c)) throw new MoistureError('must be below the room\'s cooling setpoint', `${zp}.cooling_coil_supply_c`)
    coil = { supply_c: cs, sensible_cooling_w: a.cooling_w }
  } else if (zone.setpoints.cool_c != null) assumes.push('cooling does not dry the room: no cooling coil supply temperature is stated (a coil at 13 °C would, as EnergyPlus\'s ideal loads does)')
  const run = runMoisture({
    hours: H, steps_per_hour: a.steps_per_hour, between: a.between, volume_m3: zone.area_m2 * zone.height_m, capacitance_multiplier: capacitance.value,
    pressure: a.weather.hours.pressure, outdoor: { dry_bulb: a.weather.hours.dry_bulb, rh_pct: a.weather.hours.relative_humidity }, theta_air: a.theta_air, paths: a.paths, people_latent_w: peopleW, sources,
    dehumidify: dehum, dehumidify_hours: dehum ? hoursOf('cool_c') : null, humidify: humid, humidify_hours: humid ? hoursOf('heat_c') : null,
    coil, warmup_days: a.warmup_days,
  })
  let lat = 0, hum = 0, hi = 0, lo = 0, hiU = 0, loU = 0, mn = Infinity, mx = -Infinity, mean = 0
  for (let h = 0; h < H; h++) {
    lat += run.latent_cooling_w[h]; hum += run.humidification_w[h]
    const r = run.rh_pct[h], u = sh ? sh.in_use[h] === 1 : true
    if (r > RH_HIGH_PCT) { hi++; if (u) hiU++ }
    if (r < RH_LOW_PCT) { lo++; if (u) loU++ }
    mn = Math.min(mn, r); mx = Math.max(mx, r); mean += r / H
  }
  return {
    method: `${MOISTURE_METHOD}; people latent ${people ? people.source : 'none'}; outdoor air at its own density (EnergyPlus "Outdoor" basis)`,
    people, capacitance_multiplier: capacitance,
    cooling_coil: coil ? `supply air at ${coil.supply_c} °C, at most saturated, while cooling (as EnergyPlus's ideal loads)` : null,
    dehumidify: dehumLabel, humidify: humidLabel,
    hourly: { w_kg_per_kg: run.w, rh_pct: run.rh_pct, latent_cooling_w: run.latent_cooling_w, humidification_w: run.humidification_w },
    annual: {
      latent_cooling_kwh: lat / 1000, humidification_kwh: hum / 1000, hours_rh_above_70: hi, hours_rh_below_30: lo,
      hours_rh_above_70_in_use: hiU, hours_rh_below_30_in_use: loU, rh_pct: { min: mn, mean, max: mx },
    },
    balance: run.lines, closure_max_kg: run.closure_max_kg, assumes,
  }
}
