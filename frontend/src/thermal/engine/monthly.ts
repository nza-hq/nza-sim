/**
 * The monthly estimate (Brief 122 P1): a Static engine, labelled as such (CLAUDE.md Rule 7). It never claims to be the
 * hourly run's output and has its own result type; nothing reads one as the other (Rule 11).
 *
 * Method: the monthly quasi-steady calculation of ISO 52016-1:2017 clause 6.6 (the successor of ISO 13790:2008
 * clause 7 and 12), per zone and calendar month:
 *
 *   Q_H = Q_ht,H − η_H · Q_gn            Q_C = Q_gn − η_C · Q_ht,C
 *   Q_ht = (H_tr + H_ve) · (θ_set − θ_e,m) · t_m      (ground elements against the ground temperature)
 *   η_H = (1 − γ^a) / (1 − γ^(a+1)),  γ = Q_gn / Q_ht,H        η_C = (1 − λ^−a) / (1 − λ^−(a+1)),  λ = Q_gn / Q_ht,C
 *   a = a_0 + τ / τ_0  (a_0 = 1, τ_0 = 15 h: ISO 13790 Table 9 / 12.2.1.1),  τ = C_m / (H_tr + H_ve)
 *
 * Inputs are the hourly run's own: the same document, library, element builders (U, films, sky factor), bridging,
 * infiltration, vent coefficients, sun on each surface and glazing optics, and gain profiles. Each month's figures
 * are sums of the same hourly weather the hourly run reads. What the method leaves out is stated in `notes`.
 *
 * Every term is a line (Rule 9): the lines of each zone sum to zero every month, heating and cooling included.
 * `gains_not_used` is the gain the room could not use at its heating setpoint ((1 − η_H) · Q_gn, less what cooling
 * removed): it raises the room above the setpoint and leaves through the fabric and air.
 */
import type { ModelDocument } from '../schema/model'
import type { ConstructionBody, Element, Layer } from './elements'
import { ElementError, innerElement, opaqueElement, windowElement } from './elements'
import { AirError, infiltration, ventCoefficient, type Vent } from './air'
import { siteTerrain } from './airflow'
import { outsideFace, outsideFaceZ, radiantH, rainInputs, skyInfrared } from './outsideConvection'
import { BridgingError, computeBridging, exposedOutline } from './bridging'
import { ENGINE_CONSTANTS as K, heatFlowDirection } from './constants'
import { GainsError, zoneGains } from './gains'
import { GlazingError, simpleGlazingAngular, simpleGlazingOptics } from './glazing'
import { finishLayers, groundTemperature, ModelError, surfaceLayers, zoneSetpointHours } from './model'
import { GroundError, groundPlan } from './ground'
import type { BreakdownLine } from './results'
import { shadingFactor } from './shading'
import { VentilationError, zoneVentilation, type ZoneVentilation } from './ventilation'
import { BlindError, blindClosed, blindOptics, checkBlind, type Blind } from './blinds'
import { solarOnSurface, type SolarOptions } from './solar'
import { siteShading, type SiteShading } from './obstructions'
import type { SurfaceIrradiance, Weather } from './types'

/** ISO 13790:2008 12.2.1.1 / ISO 52016-1 monthly: the utilisation's numerical parameters, heating and cooling. */
export const MONTHLY_CONSTANTS = {
  a_0: 1,
  tau_0_h: 15,
  /** ISO 13790:2008 13.2.2, intermittent heating: the empirical correlation factor b_H,red and the reference time
   * constant τ_H,0, h (17 Nov 2026). */
  b_red: 3,
  tau_H0_h: 15,
  /**
   * The effective heat capacity C_m, after ISO 13786:2017 Annex C (simplified): each inside face takes its layers'
   * heat capacity up to 0.10 m deep, half the element's thickness, or the first insulating layer, whichever comes
   * first. Insulating here: a no-mass layer, or a layer with conductivity below 0.1 W/mK (our reading; stated).
   */
  kappa_depth_m: 0.1,
  insulating_conductivity_w_per_mk: 0.1,
  /**
   * Brief 124 D5: 'periodic' takes each face's κ from ISO 13786:2017's periodic (24 h) method over the whole layer
   * stack with its surface resistances, so mass behind a finish counts in part; 'simplified' is the 10 cm rule above
   * (all or nothing at the first insulating layer), kept for the record.
   */
  kappa_method: 'periodic' as 'periodic' | 'simplified',
  kappa_period_s: 86_400,
} as const

export interface MonthlyOptions {
  solar: SolarOptions
  glazing_solar: 'g_value' | 'optical'
  internal_gains: 'none' | 'profiles'
  /**
   * 3 Dec 2026 (extended office stress test): 'alone' (the default) takes each room alone, heat between rooms not
   * counted. 'iso13790_zones' takes rooms that touch (a partition, floor or ceiling between them) and whose setpoints
   * differ by no more than 4 K as one zone, after ISO 13790:2008 6.3.2's zoning condition: their losses, gains and heat
   * capacity are summed, the month is worked once, and the result is shared back in proportion to what each room asks.
   * What a room gives to or takes from the others of its zone is its 'interzone' line.
   */
  coupling?: 'alone' | 'iso13790_zones'
  /** 3 Dec 2026 (student tower thread): 'document' counts each zone's mechanical ventilation (MVHR at its flow ×
   * (1 − recovery), extract and supply fans, natural entries) hour by hour, as the hourly run's ventilation.ts gives it;
   * absent or 'none' leaves it out (the referees). */
  ventilation?: 'none' | 'document'
  /**
   * 3 Dec 2026 (Linzie, decision card 23:31, "Yes, match the hourly run"): 'doe2' takes each outside face's film as the
   * hourly run does, EnergyPlus's DOE-2 convection from the wind at the face's height and the site's terrain (1,000 W/m²K
   * while it rains) plus long-wave at the hour's air temperature, hour by hour; the month uses the mean of the hourly U.
   * Absent or 'iso6946' keeps ISO 6946's fixed R_se 0.04 (the referees).
   */
  outside_film?: 'iso6946' | 'doe2'
}

export interface MonthlyZone {
  zone_id: string
  floor_m2: number
  heating_kwh: number
  cooling_kwh: number
  monthly: { heating_kwh: number[]; cooling_kwh: number[] }
  /** Each term over the year, kWh, positive into the zone; sums to zero (Rule 9). */
  breakdown: BreakdownLine[]
  /** Conductances and the time constant the utilisation used. */
  h_tr_w_per_k: number
  h_ve_w_per_k: number
  c_m_j_per_k: number
  tau_h: number
}

export interface MonthlyResults {
  engine: 'monthly-static'
  method: 'ISO 52016-1 monthly quasi-steady'
  constants: typeof MONTHLY_CONSTANTS
  zones: MonthlyZone[]
  /** What this estimate leaves out or assumes, in words (shown with it). */
  notes: string[]
  run_ms: number
}

/** Per weather file: monthly hours, mean air and wind, and the ground temperature. Cached by the weather object. */
interface MonthlyWeather { hours: number[]; theta_e: number[]; wind: number[]; tg: number; sun: Map<string, MonthlySun>; optics: Map<string, MonthlyOptics> }
/** Per orientation: monthly sums of total, direct and diffuse irradiance, Wh/m². */
interface MonthlySun { total: number[]; raw: SurfaceIrradiance | null }
/** Per orientation, U and g (optical glazing): monthly transmitted (all, beam) and pane-absorbed solar per m² of glass, Wh. */
interface MonthlyOptics { t: number[]; beam: number[]; a: number[] }
const cache = new WeakMap<Weather, Map<string, MonthlyWeather>>()

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
const zeros = () => new Array<number>(12).fill(0)

function monthlyWeather(weather: Weather, solar: SolarOptions): MonthlyWeather {
  let byOpt = cache.get(weather)
  if (!byOpt) { byOpt = new Map(); cache.set(weather, byOpt) }
  const key = JSON.stringify(solar)
  let w = byOpt.get(key)
  if (w) return w
  const H = weather.hours.count, hours = zeros(), te = zeros(), wind = zeros()
  for (let h = 0; h < H; h++) {
    const m = weather.hours.month[h] - 1
    hours[m]++; te[m] += weather.hours.dry_bulb[h]; wind[m] += weather.hours.wind_speed[h]
  }
  for (let m = 0; m < 12; m++) if (hours[m] > 0) { te[m] /= hours[m]; wind[m] /= hours[m] }
  w = { hours, theta_e: te, wind, tg: groundTemperature(weather), sun: new Map(), optics: new Map() }
  byOpt.set(key, w)
  return w
}

function sunOn(weather: Weather, W: MonthlyWeather, solar: SolarOptions, az: number, tilt: number, shade?: { s: SiteShading; i: number } | null): MonthlySun {
  // Brief 136: a shaded surface's own sun (the hourly run's, summed by month), not shared by orientation.
  const tag = shade ? shade.s.key(shade.i) : null
  const k = tag ? `${az}|${tilt}|${tag}` : `${az}|${tilt}`
  let s = W.sun.get(k)
  if (s) return s
  const irr = tag ? shade!.s.irradiance(shade!.i, sunOn(weather, W, solar, az, tilt).raw!) : solarOnSurface(weather, az, tilt, solar)
  const total = zeros()
  for (let h = 0; h < weather.hours.count; h++) total[weather.hours.month[h] - 1] += irr.total[h]
  s = { total, raw: irr }
  W.sun.set(k, s)
  return s
}

function opticsOn(weather: Weather, W: MonthlyWeather, sun: MonthlySun, az: number, tilt: number, u: number, g: number, path: string, tag = '', blind: Blind | null = null, sf = 1): MonthlyOptics {
  const k = `${az}|${tilt}|${u}|${g}${tag}|${blind ? JSON.stringify(blind) + '|' + sf : ''}`
  let o = W.optics.get(k)
  if (o) return o
  const op = simpleGlazingOptics(u, g, path), ang = simpleGlazingAngular(u, g, op, path)
  const irr = sun.raw!
  o = { t: zeros(), beam: zeros(), a: zeros() }
  // The hourly run's own per-hour optics (model.ts buildElements), summed by month.
  for (let h = 0; h < weather.hours.count; h++) {
    const m = weather.hours.month[h] - 1
    const dif = irr.diffuse[h] + irr.reflected[h]
    let tb = 0, ab = 0
    if (irr.direct[h] > 0) { const p = ang.at(irr.cos_incidence[h]); tb = irr.direct[h] * p.t; ab = irr.direct[h] * (1 - p.t - p.r) }
    const t = tb + dif * ang.t_dif
    // A blind closed this hour (blinds.ts, as the hourly run): part back out, part into the glass, no beam on the floor.
    if (blind && blindClosed(blind, irr.total[h] * sf)) { const bo = blindOptics(blind, ang); o.t[m] += t * (1 - bo.out - bo.glass); o.a[m] += ab + dif * ang.a_dif + t * bo.glass; continue }
    o.t[m] += t; o.beam[m] += tb; o.a[m] += ab + dif * ang.a_dif
  }
  W.optics.set(k, o)
  return o
}

/** A 2×2 complex matrix [[a, b], [c, d]], each entry [re, im]. */
type C = [number, number]
type M = [C, C, C, C]
const cmul = (x: C, y: C): C => [x[0] * y[0] - x[1] * y[1], x[0] * y[1] + x[1] * y[0]]
const cadd = (x: C, y: C): C => [x[0] + y[0], x[1] + y[1]]
const mmul = (a: M, b: M): M => [
  cadd(cmul(a[0], b[0]), cmul(a[1], b[2])), cadd(cmul(a[0], b[1]), cmul(a[1], b[3])),
  cadd(cmul(a[2], b[0]), cmul(a[3], b[2])), cadd(cmul(a[2], b[1]), cmul(a[3], b[3])),
]
const resistanceMatrix = (r: number): M => [[1, 0], [-r, 0], [0, 0], [1, 0]]

/** ISO 13786:2017 eq. (6)–(9): one homogeneous layer's heat transfer matrix at period T. */
function layerMatrix(l: Layer): M {
  if (l.kind === 'Material:NoMass') return resistanceMatrix(l.thermal_resistance ?? 0)
  const d = l.thickness ?? 0, k = l.conductivity ?? 0, rho = l.density ?? 0, cp = l.specific_heat ?? 0
  if (!(rho > 0 && cp > 0)) return resistanceMatrix(k > 0 ? d / k : 0)
  const delta = Math.sqrt((k * MONTHLY_CONSTANTS.kappa_period_s) / (Math.PI * rho * cp)), x = d / delta
  const ch = Math.cosh(x), sh = Math.sinh(x), c = Math.cos(x), sn = Math.sin(x)
  const z11: C = [ch * c, sh * sn]
  const z12: C = [(-delta / (2 * k)) * (sh * c + ch * sn), (-delta / (2 * k)) * (ch * sn - sh * c)]
  const z21: C = [(-k / delta) * (sh * c - ch * sn), (-k / delta) * (sh * c + ch * sn)]
  return [z11, z12, z21, z11]
}

/**
 * Brief 124 D5: κ₁·A of one inside face, J/K, after ISO 13786:2017 (periodic method, 24 h): the matrix of the whole
 * stack from this face (surface resistance R_s1, the layers from this face, R_s2 on the far side), and
 * κ₁ = T/2π · |(Z₁₁ − 1)/Z₁₂| (eq. 18). A finish's resistance reduces the mass behind it in part, not to nothing.
 */
function facePeriodicCapacity(layersFromFace: Layer[], rs1: number, rs2: number, area: number): number {
  let z = resistanceMatrix(rs1)
  for (const l of layersFromFace) z = mmul(layerMatrix(l), z)
  z = mmul(resistanceMatrix(rs2), z)
  const num: C = [z[0][0] - 1, z[0][1]], den = z[1]
  const mag = Math.hypot(num[0], num[1]) / Math.hypot(den[0], den[1])
  return (MONTHLY_CONSTANTS.kappa_period_s / (2 * Math.PI)) * mag * area
}

const rsi = (tiltDeg: number) => { const d = heatFlowDirection(tiltDeg); return d === 'upward' ? K.R_si_upward : d === 'downward' ? K.R_si_downward : K.R_si_horizontal }

/** κ·A of one inside face, J/K, by the method in MONTHLY_CONSTANTS (Brief 124 D5). */
function faceKappa(layersFromFace: Layer[], rs1: number, rs2: number, area: number): number {
  return MONTHLY_CONSTANTS.kappa_method === 'periodic' ? facePeriodicCapacity(layersFromFace, rs1, rs2, area) : faceCapacity(layersFromFace, area)
}

/** κ·A of one inside face, J/K, from the layers in order from that face (ISO 13786 Annex C, simplified). */
function faceCapacity(layersFromFace: Layer[], area: number): number {
  const total = layersFromFace.reduce((s, l) => s + (l.kind === 'Material:NoMass' ? 0 : l.thickness ?? 0), 0)
  const dMax = Math.min(MONTHLY_CONSTANTS.kappa_depth_m, total / 2)
  let d = 0, c = 0
  for (const l of layersFromFace) {
    if (l.kind === 'Material:NoMass' || (l.conductivity ?? 0) < MONTHLY_CONSTANTS.insulating_conductivity_w_per_mk) break
    const t = Math.min(l.thickness ?? 0, dMax - d)
    if (!(t > 0)) break
    c += (l.density ?? 0) * (l.specific_heat ?? 0) * t
    d += t
    if (d >= dMax - 1e-12) break
  }
  return c * area
}

const util = (r: number, a: number) => {
  // ISO 13790 eq. (52)/(64): r = γ (heating) or 1/λ (cooling).
  if (!(r > 0)) return 1
  if (Math.abs(r - 1) < 1e-9) return a / (a + 1)
  return (1 - r ** a) / (1 - r ** (a + 1))
}

/**
 * The monthly estimate for every zone of a document. Errors as the hourly run's (`ModelError`, with the document path).
 * Each zone is taken alone at its own setpoints; heat between zones is not counted (in Fabric only every zone has the
 * same setpoint). Heating hours, setbacks and heating profiles (17 Nov 2026) reduce the month's heating by ISO
 * 13790:2008 13.2.2's intermittent-heating factor a_H,red = 1 − b_red·(τ_H,0/τ)·γ_H·(1 − f_H,hr), b_red 3, τ_H,0 15 h,
 * at least f_H,hr, where f_H,hr is the share of the month's hours at the heating setpoint (heat_c). Before, a school
 * heated 06:00–16:00 on school days came out at about 2.5 times the hourly run's heating.
 */
export function runMonthly(doc: ModelDocument, weather: Weather, library: Record<string, ConstructionBody>, options: MonthlyOptions): MonthlyResults {
  const t0 = now()
  const W = monthlyWeather(weather, options.solar)
  // Brief 136: overshading of each surface's sun (the hourly run's tables); null without doc.obstructions.
  const shade = siteShading(doc, weather, options.solar)
  const notes: string[] = [
    'Monthly estimate (static): ISO 52016-1 monthly method. Not the hourly run.',
    'Each room alone; heat between rooms is not counted.',
  ]
  const zIndex = new Map(doc.zones.map((z, i) => [z.id, i]))
  const Zn = doc.zones.length
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const wrap = <T>(f: () => T): T => {
    try { return f() } catch (e) {
      if (e instanceof ElementError || e instanceof AirError || e instanceof BridgingError || e instanceof GlazingError || e instanceof GainsError) throw new ModelError(e.message.slice(e.path.length + 2), e.path)
      throw e
    }
  }
  const weatherAir = doc.building.air.method === 'weather_driven'
  if (shade) notes.push('Overshading (Brief 136): each surface\'s sun is the hourly run\'s, past the neighbouring blocks, trees and the building\'s own wings; its sky long-wave view is not reduced in this estimate.')
  if (weatherAir) notes.push('Weather-driven air is not in this estimate: leakage is q50 ÷ 20 and permanent vents use today\'s wind formula.')
  // Brief 133: ISO 13370's ground (ground.ts), the same equivalent floors and monthly virtual temperatures as the run.
  let gPlan: ReturnType<typeof groundPlan>
  try { gPlan = groundPlan(doc, weather, library, (r, p) => finishLayers(r, library, p)) } catch (e) {
    if (e instanceof GroundError || e instanceof ElementError) throw new ModelError(e.message.slice(e.path.length + 2), e.path)
    throw e
  }
  const gFloor = new Map((gPlan?.floors ?? []).map((f) => [f.surface_id, f]))
  if (gPlan) notes.push(`Ground floors: ${gPlan.label}, each month against its virtual ground temperature (ISO 13370 Annex F).`)

  // Intermittent heating (ISO 13790:2008 13.2.2): each month's share of hours at the heating setpoint.
  let spHours: ReturnType<typeof zoneSetpointHours>
  try { spHours = zoneSetpointHours(doc, weather.hours) } catch (e) { if (e instanceof ModelError) throw e; throw e }
  const atSetpoint = spHours.map((sp, zi) => {
    const heatC = doc.zones[zi].setpoints.heat_c
    const f = new Array(12).fill(1) as number[]
    if (!sp || heatC == null) return f
    const on = new Array(12).fill(0) as number[], all = new Array(12).fill(0) as number[]
    for (let h = 0; h < weather.hours.count; h++) {
      const m = weather.hours.month[h] - 1
      all[m]++
      if (sp.hourly.heat_c[h] >= heatC - 0.05) on[m]++
    }
    return f.map((_, m) => (all[m] > 0 ? on[m] / all[m] : 1))
  })
  if (atSetpoint.some((f) => f.some((x) => x < 1))) notes.push('Heating hours and setbacks: taken by ISO 13790\'s monthly intermittent-heating factor (rooms that cool down outside their hours lose less heat); the hourly run follows them hour by hour.')

  // Per zone: conductances, mass, monthly gains (Wh), and the lines.
  interface ZB {
    lossLines: { term: BreakdownLine['term']; surface_id: string | null; profile_id?: string; h: number; ground: boolean; hm?: number[]; tgm?: number[] }[]
    gainLines: { term: BreakdownLine['term']; surface_id: string | null; profile_id?: string; wh: number[] }[]
    cm: number; envelopeArea: number; glazingAreas: number[]; glazingGroups: string[]; hasRoof: boolean; hasGround: boolean; sharedSlabs: number; slabAbove: boolean; slabBelow: boolean; glazingCounts: (number | null)[]
    vents: number; inside: { area: number; alpha: number | null; window: { t: number; a: number; n: number } | null; floor: boolean }[]
    tr: number[]; beam: number[]; paneIn: number[]
  }
  // The hourly run's outside film, per face, as monthly means of U and of U·R_se (for the sun and sky on the face).
  const doe2 = options.outside_film === 'doe2'
  const terrain = doe2 ? siteTerrain(doc.building.site).terrain : null
  const rain = doe2 ? rainInputs(weather.hours) : null
  const tSky = doe2 ? Float64Array.from(skyInfrared(weather.hours).ir, (ir) => Math.pow(ir / K.sigma, 0.25) - 273.15) : null
  if (doe2) notes.push('Outside film as the hourly run: EnergyPlus\'s DOE-2 convection from the wind at each face\'s height and the site\'s terrain (1,000 W/m²K while it rains), plus long-wave at the outdoor air temperature, and the sky from the weather file\'s infrared, hour by hour; the month takes the mean U. The face\'s temperature for the still-air part is a steady estimate, and the wet bulb is taken as the dry bulb.')
  // Faces alike (wind at the same height, same way, same U and setpoint) share one hourly sum. For speed (the instant
  // tier), the weather's part of DOE-2 is worked once per hour and each face's part once per face: V^b = f^b · v^b and
  // ∛|ΔT| = ∛|θ − θe| · ∛(U·R_se). The same arithmetic as doe2Film and naturalFilm (outsideConvection.ts), checked
  // against them in the tests.
  const filmCache = new Map<string, { um: number[]; rseU: number[]; sky: number[]; mean: number }>()
  const H = weather.hours, NH = H.count
  const fw = doe2 ? (() => {
    const wet = new Uint8Array(NH), vW = new Float64Array(NH), vL = new Float64Array(NH)
    for (let h = 0; h < NH; h++) {
      wet[h] = +((rain!.rain_code != null && rain!.rain_code[h] >= K.rain_code_at_least) || (rain!.precipitation_mm != null && rain!.precipitation_mm[h] >= K.rain_precipitation_mm))
      const v = Math.max(0, H.wind_speed[h])
      vW[h] = v > 0 ? Math.pow(v, K.doe2_windward_b) : 0; vL[h] = v > 0 ? Math.pow(v, K.doe2_leeward_b) : 0
    }
    return { wet, vW, vL, byEps: new Map<number, { hr: Float64Array; sky: Float64Array }>(), byTheta: new Map<number, Float64Array>() }
  })() : null
  const epsArrays = (eps: number) => {
    let a = fw!.byEps.get(eps)
    if (!a) {
      a = { hr: new Float64Array(NH), sky: new Float64Array(NH) }
      for (let h = 0; h < NH; h++) { const te = H.dry_bulb[h], ts = tSky![h]; a.hr[h] = radiantH(eps, te, te); a.sky[h] = radiantH(eps, te, ts) * (ts - te) }
      fw!.byEps.set(eps, a)
    }
    return a
  }
  const thetaCbrt = (theta: number) => {
    let a = fw!.byTheta.get(theta)
    if (!a) { a = Float64Array.from(H.dry_bulb, (te) => Math.sign(theta - te) * Math.cbrt(Math.abs(theta - te))); fw!.byTheta.set(theta, a) }
    return a
  }
  const filmMonths = (zi: number, s: { tilt_deg: number; azimuth_deg?: number | null }, e: Element, uIso: number) => {
    const z = doc.zones[zi]
    const face = outsideFace(outsideFaceZ(z, s.tilt_deg), terrain!, s.azimuth_deg ?? 0, s.tilt_deg, e.kind === 'window', e.h_re / K.h_re_per_emissivity)
    const theta = z.setpoints.heat_c ?? z.setpoints.cool_c ?? null  // an unconditioned loft: no face-to-air difference
    const key = `${face.wind_factor}|${face.azimuth_deg}|${face.cos_tilt}|${face.roughness}|${face.emissivity}|${uIso}|${theta}`
    const hit = filmCache.get(key)
    if (hit) return hit
    const rRest = 1 / uIso - K.R_se
    const { hr, sky: skyH } = epsArrays(face.emissivity)
    const cb = theta == null ? null : thetaCbrt(theta), cbU = Math.cbrt(uIso * K.R_se)
    const c = Math.abs(face.cos_tilt)
    // naturalFilm: ΔT > 0 is unstable on a face looking up, ΔT < 0 on one looking down; a wall (cos 0) is stable both ways.
    const kPos = face.cos_tilt > 0 ? K.tarp_unstable_a / (K.tarp_unstable_b - c) : K.tarp_stable_a / (K.tarp_stable_b + c)
    const kNeg = face.cos_tilt < 0 ? K.tarp_unstable_a / (K.tarp_unstable_b - c) : K.tarp_stable_a / (K.tarp_stable_b + c)
    const horiz = c >= K.doe2_horizontal_cos
    const fW = K.doe2_windward_a * Math.pow(face.wind_factor, K.doe2_windward_b), fL = K.doe2_leeward_a * Math.pow(face.wind_factor, K.doe2_leeward_b)
    const R = face.roughness, vs = face.view_sky
    const um = zeros(), rseU = zeros(), sky = zeros()
    for (let h = 0; h < NH; h++) {
      const m = H.month[h] - 1
      let hc: number
      if (fw!.wet[h]) hc = K.h_ce_rain
      else {
        const x = cb ? cb[h] * cbU : 0
        const hn = x > 0 ? kPos * x : x < 0 ? -kNeg * x : 0
        let windward = horiz
        if (!windward) { let d = Math.abs(H.wind_direction[h] - face.azimuth_deg); if (d > 180) d = 360 - d; windward = d <= K.doe2_leeward_beyond_deg }
        const hf = windward ? fW * fw!.vW[h] : fL * fw!.vL[h]
        hc = Math.max(K.h_ce_min, hn + R * (Math.sqrt(hn * hn + hf * hf) - hn))
      }
      const ho = hc + hr[h]
      const u = 1 / (1 / ho + rRest), q = u / ho
      um[m] += u; rseU[m] += q
      // The sky's long-wave on the face (EnergyPlus's view to the sky), the share that reaches the room, Wh/m².
      sky[m] += q * vs * skyH[h]
    }
    for (let m = 0; m < 12; m++) { const n = W.hours[m]; um[m] = n > 0 ? um[m] / n : uIso; rseU[m] = n > 0 ? rseU[m] / n : uIso * K.R_se }
    const out = { um, rseU, sky, mean: um.reduce((t, x, m) => t + x * W.hours[m], 0) / NH }
    filmCache.set(key, out)
    return out
  }
  const Z: ZB[] = doc.zones.map(() => ({ lossLines: [], gainLines: [], cm: 0, envelopeArea: 0, glazingAreas: [], glazingGroups: [], hasRoof: false, hasGround: false, sharedSlabs: 0, slabAbove: false, slabBelow: false, glazingCounts: [], vents: 0, inside: [], tr: zeros(), beam: zeros(), paneIn: zeros() }))
  let nullFlowMode = false
  const ceilings: { room: number; loft: number; surface_id: string; h: number }[] = []
  /** Conditioned zones that touch (an inside surface between them), for 'iso13790_zones'. */
  const links: [number, number][] = []
  // Permanent vents (trickle vents, louvres) on any outside surface, a window's frame included (3 Dec 2026: the
  // vents on windows were skipped, so a trickle vent changed nothing in this estimate).
  const addVents = (s: (typeof doc.surfaces)[number], path: string) => {
    const T = Z[zIndex.get(s.zone_a)!]
    s.openings.forEach((o, j) => {
        if (o.kind !== 'permanent_vent' || !(o.area_m2 > 0)) return
        const p = `${path}.openings[${j}]`
        if (o.cd == null) throw new ModelError('required', `${p}.cd`)
        let mode = o.flow_mode
        if (mode == null) {
          if (!weatherAir) throw new ModelError('required', `${p}.flow_mode`)
          mode = 'single_sided'; nullFlowMode = true
        }
        const v: Vent = { surface_id: s.id, area_m2: o.area_m2, cd: o.cd, flow_mode: mode as Vent['flow_mode'] }
        T.vents += wrap(() => ventCoefficient(v, doc.building.site.exposure, p))
    })
  }
  const seen = new Set<string>()
  doc.zones.forEach((zone, zi) => {
    for (const id of zone.surfaces) {
      if (seen.has(id)) continue
      seen.add(id)
      const i = doc.surfaces.findIndex((s) => s.id === id)
      const s = doc.surfaces[i], path = `surfaces[${i}]`
      const za = zIndex.get(s.zone_a)!, zb = zIndex.get(s.zone_b)
      const b = library[s.construction_ref.key]
      if (!b) throw new ModelError(`construction "${s.construction_ref.key}" is not in the library given to the engine`, `${path}.construction_ref.key`)
      const layers = b.layers ?? []
      const ref = s.construction_ref
      if (zb !== undefined) {
        // Brief 124 (D3): with both inside faces' finishes.
        const layers = surfaceLayers(s, library, path)
        // Between zones or within one: mass only (heat between zones is not counted). Layers run zone_b → zone_a.
        const e = wrap(() => innerElement({ id: s.id, area_m2: s.area_m2, tilt_deg: s.tilt_deg, layers, path }))
        Z[za].cm += faceKappa([...layers].reverse(), rsi(s.tilt_deg), rsi(180 - s.tilt_deg), s.area_m2)
        Z[zb].cm += faceKappa(layers, rsi(180 - s.tilt_deg), rsi(s.tilt_deg), s.area_m2)
        Z[za].inside.push({ area: s.area_m2, alpha: s.inside_solar_absorptance ?? null, window: null, floor: s.tilt_deg > 120 })
        Z[zb].inside.push({ area: s.area_m2, alpha: s.inside_solar_absorptance_b ?? null, window: null, floor: 180 - s.tilt_deg > 120 })
        // Brief 123 P4: a ceiling to an unconditioned loft carries heat (ISO 13789 6.4, below); its area is in the room's
        // envelope for leakage, and it is not a slab between storeys (as the hourly run, model.ts buildElements).
        const ua = doc.zones[za].conditioning === 'unconditioned', ub = doc.zones[zb].conditioning === 'unconditioned'
        if (ua !== ub) {
          const room = ua ? zb : za, loft = ua ? za : zb
          Z[room].envelopeArea += s.area_m2
          ceilings.push({ room, loft, surface_id: s.id, h: e.u_w_per_m2k * s.area_m2 })
        } else if ((s.kind === 'floor' || s.kind === 'ceiling') && zb !== za) {
          links.push([za, zb])
          // A level counts once (as the hourly run, model.ts).
          if (s.kind === 'ceiling') { Z[za].slabAbove = true; Z[zb].slabBelow = true } else { Z[za].slabBelow = true; Z[zb].slabAbove = true }
          for (const q of [za, zb]) Z[q].sharedSlabs = +Z[q].slabAbove + +Z[q].slabBelow
        }
        if (!ua && !ub && zb !== za && s.kind !== 'floor' && s.kind !== 'ceiling') links.push([za, zb])
        continue
      }
      const T = Z[za]
      T.envelopeArea += s.area_m2
      if (s.kind === 'glazing') {
        const u = num(ref.u_value_override) ?? num(b.u_value_W_per_m2K)
        if (u == null) throw new ModelError('glazing needs a U (override or library u_value_W_per_m2K)', `${path}.construction_ref`)
        const g = num(ref.g_value_override) ?? num(s.g_value) ?? num(b.g_value)
        if (g == null) throw new ModelError('glazing needs a g-value (override, surface or library)', `${path}.g_value`)
        const ff = s.frame_fraction
        if (ff == null) throw new ModelError('required', `${path}.frame_fraction`)
        const hasShading = !!(s.shading?.overhang?.depth_m || s.shading?.fins?.left_depth_m || s.shading?.fins?.right_depth_m || s.shading?.frame?.depth_m)
        if (hasShading && s.facade == null) throw new ModelError('shading needs the facade label', `${path}.facade`)
        const sf = s.facade ? shadingFactor(s.facade, s.shading) : 1
        if (s.blind) { try { checkBlind(s.blind, `${path}.blind`) } catch (e) { if (e instanceof BlindError) throw new ModelError(e.message.slice(e.path.length + 2), e.path); throw e } }
        const optical = options.glazing_solar === 'optical'
        const e: Element = wrap(() => windowElement({ id: s.id, area_m2: s.area_m2, tilt_deg: s.tilt_deg, u, emissivity: s.thermal_emissivity, path, optics: optical ? { interior_transmitted: 0, interior_absorbed: 0 } : null }))
        const rse = 1 / e.g_boundary
        const fm = doe2 ? filmMonths(za, s, e, u) : null
        T.lossLines.push(fm ? { term: 'conduction', surface_id: s.id, h: fm.mean * s.area_m2, hm: fm.um.map((x) => x * s.area_m2), ground: false } : { term: 'conduction', surface_id: s.id, h: u * s.area_m2, ground: false })
        const rseUg = (m: number) => (fm ? fm.rseU[m] : rse * u)
        if (fm) T.gainLines.push({ term: 'sky_longwave', surface_id: s.id, wh: fm.sky.map((x) => x * s.area_m2) })
        else if (e.f_sky > 0) T.gainLines.push({ term: 'sky_longwave', surface_id: s.id, wh: W.hours.map((n, m) => -rseUg(m) * s.area_m2 * e.f_sky * e.h_re * K.delta_theta_sky_k * n) })
        const up = s.tilt_deg <= 90 + 1e-9
        const sun = up ? sunOn(weather, W, options.solar, s.azimuth_deg ?? 0, s.tilt_deg, shade && { s: shade, i }) : null
        const share = (1 - ff) * sf
        let win: ZB['inside'][number]['window'] = null
        if (optical) {
          const op = wrap(() => simpleGlazingOptics(u, g, path)), ang = wrap(() => simpleGlazingAngular(u, g, op, path))
          // The pane's absorbed solar flows inward by its share of the resistance to outside (the hourly run's middle node).
          const r = 2 / e.g[0], n = (rse + r / 2) * u
          win = { t: (1 - ff) * ang.t_dif, a: (1 - ff) * ang.a_dif + ff, n }
          if (sun) {
            const o = wrap(() => opticsOn(weather, W, sun, s.azimuth_deg ?? 0, s.tilt_deg, u, g, path, shade?.key(i) ?? '', s.blind ?? null, sf))
            const tr = o.t.map((x) => x * share * s.area_m2)
            T.gainLines.push({ term: 'solar_transmitted', surface_id: s.id, wh: tr })
            T.gainLines.push({ term: 'glazing_solar_absorbed', surface_id: s.id, wh: o.a.map((x) => x * share * s.area_m2 * n) })
            for (let m = 0; m < 12; m++) { T.tr[m] += tr[m]; T.beam[m] += o.beam[m] * share * s.area_m2 }
          }
        } else if (sun) {
          if (s.blind) throw new ModelError("a blind needs the optical window model (glazing_solar 'optical')", `${path}.blind`)
          const tr = sun.total.map((x) => x * g * K.glazing_angle_factor * share * s.area_m2)
          T.gainLines.push({ term: 'solar_transmitted', surface_id: s.id, wh: tr })
          for (let m = 0; m < 12; m++) T.tr[m] += tr[m]
        }
        T.inside.push({ area: s.area_m2, alpha: null, window: win, floor: false })
        T.glazingAreas.push(s.area_m2)
        // The schema's window_count is across the facade on each storey: the surface has that many on each of its zone's storeys.
        T.glazingCounts.push(s.window_count != null && s.window_count > 0 ? s.window_count * doc.zones[za].storeys : null)
        T.glazingGroups.push(`${s.facade ?? ''}|${s.azimuth_deg ?? ''}|${s.tilt_deg}`)
        addVents(s, path)
        continue
      }
      const outside = (s.kind === 'wall' || s.kind === 'roof' || s.kind === 'floor') && s.zone_b === 'outside'
      const ground = s.kind === 'ground' && s.zone_b === 'ground'
      if (!outside && !ground) throw new ModelError(`a ${s.kind} facing "${s.zone_b}" needs another zone`, path)
      if (s.kind === 'roof') T.hasRoof = true
      if (ground) T.hasGround = true
      const stated = num(ref.u_value_override) ?? num((b as { u_value_override?: unknown }).u_value_override) ?? num(b.u_value_W_per_m2K)
      const fin = wrap(() => finishLayers(s.inside_finish, library, `${path}.inside_finish`))
      const e = wrap(() => opaqueElement({ id: s.id, area_m2: s.area_m2, tilt_deg: s.tilt_deg, boundary: ground ? 'ground' : 'outside', layers, stated_u: stated, emissivity: ground ? null : s.thermal_emissivity, path, inside_finish: fin, ...(ground && gFloor.has(s.id) ? { outer_layers: gFloor.get(s.id)!.outer_layers } : {}) }))
      const ua = e.u_w_per_m2k * s.area_m2
      const fm = doe2 && !ground ? filmMonths(za, s, e, e.u_w_per_m2k) : null
      T.lossLines.push(fm ? { term: 'conduction', surface_id: s.id, h: fm.mean * s.area_m2, hm: fm.um.map((x) => x * s.area_m2), ground } : { term: 'conduction', surface_id: s.id, h: ua, ground, ...(ground && gFloor.has(s.id) ? { tgm: gFloor.get(s.id)!.theta_virtual_c } : {}) })
      T.cm += faceKappa([...layers, ...fin].reverse(), rsi(s.tilt_deg), ground ? 0 : K.R_se, s.area_m2)
      if (s.inside_solar_absorptance == null) throw new ModelError('required', `${path}.inside_solar_absorptance`)
      T.inside.push({ area: s.area_m2, alpha: s.inside_solar_absorptance, window: null, floor: s.tilt_deg > 120 })
      if (outside) {
        const rse = 1 / e.g_boundary
        const rseUA = (m: number) => (fm ? fm.rseU[m] * s.area_m2 : rse * ua)
        const alpha = s.solar_absorptance
        if (alpha == null) throw new ModelError('required', `${path}.solar_absorptance`)
        const up = s.tilt_deg <= 90 + 1e-9
        if (alpha > 0 && up) {
          const sun = sunOn(weather, W, options.solar, s.azimuth_deg ?? 0, s.tilt_deg, shade && { s: shade, i })
          T.gainLines.push({ term: 'opaque_solar_absorbed', surface_id: s.id, wh: sun.total.map((x, m) => alpha * rseUA(m) * x) })
        } else T.gainLines.push({ term: 'opaque_solar_absorbed', surface_id: s.id, wh: zeros() })
        if (fm) T.gainLines.push({ term: 'sky_longwave', surface_id: s.id, wh: fm.sky.map((x) => x * s.area_m2) })
        else if (e.f_sky > 0) T.gainLines.push({ term: 'sky_longwave', surface_id: s.id, wh: W.hours.map((n, m) => -rseUA(m) * e.f_sky * e.h_re * K.delta_theta_sky_k * n) })
      }
      addVents(s, path)
    }
  })
  if (nullFlowMode) notes.push('Vents with no flow mode (weather-driven air) are taken as single-sided here.')

  // Bridging, shared over zones as the hourly network run does (Brief 104 Part 3).
  const facadeArea = new Map<string, number>()
  for (const T of Z) T.glazingGroups.forEach((g, j) => facadeArea.set(g, (facadeArea.get(g) ?? 0) + T.glazingAreas[j]))
  let gains: ReturnType<typeof zoneGains> = doc.zones.map(() => null)
  if (options.internal_gains === 'profiles') gains = wrap(() => zoneGains(doc, weather.hours, weather.header))
  // Mechanical ventilation, the hourly run's own conductances (ventilation.ts), summed by month as Σ H and Σ H·θe, so
  // each month's loss at a setpoint θ is θ·ΣH − ΣH·θe, hour by hour.
  let mech: { id: string; sumH: number[]; sumHte: number[] }[][] = doc.zones.map(() => [])
  if (options.ventilation === 'document') {
    let zv: ZoneVentilation[][]
    try { zv = zoneVentilation(doc, weather.hours) } catch (e) { if (e instanceof VentilationError) throw new ModelError(e.message.slice(e.path.length + 2), e.path); throw e }
    mech = zv.map((list) => list.map((v) => {
      const sumH = zeros(), sumHte = zeros()
      for (let h = 0; h < weather.hours.count; h++) { const m = weather.hours.month[h] - 1; sumH[m] += v.h_w_per_k[h]; sumHte[m] += v.h_w_per_k[h] * weather.hours.dry_bulb[h] }
      return { id: v.id, sumH, sumHte }
    }))
    if (mech.some((l) => l.length)) notes.push('Mechanical ventilation: each system\'s air hour by hour at its schedule, flow and heat recovery, as the hourly run takes it (an extract fan at its own flow here, not through the room\'s pressure balance).')
  } else notes.push('Mechanical ventilation is not in this estimate.')

  const P = MONTHLY_CONSTANTS
  const exposed = exposedOutline(doc.zones)
  const pre = doc.zones.map((zone, zi) => {
    const T = Z[zi], path = `zones[${zi}]`
    const volume = zone.area_m2 * zone.height_m
    const inf = wrap(() => infiltration({ q50: zone.infiltration_q50, ach: zone.infiltration_ach, envelope_area_m2: T.envelopeArea, volume_m3: volume, path }))
    const areaUA = T.lossLines.reduce((s, l) => s + l.h, 0)
    const windowPerimeter = T.glazingGroups.reduce((s, g, j) => {
      const A = facadeArea.get(g)!, a = T.glazingAreas[j], n = T.glazingCounts[j]
      if (n != null && a > 0) return s + 4 * Math.sqrt(n * a)  // as the hourly run (model.ts)
      return s + (A > 0 && a > 0 ? 4 * Math.sqrt(A) * (a / A) : 0)
    }, 0)
    const br = wrap(() => computeBridging({
      tb: doc.building.thermal_bridging, polygon: zone.polygon, storeys: zone.storeys, storey_height_m: zone.height_m,
      glazing_areas_m2: T.glazingAreas, area_ua_w_per_k: areaUA,
      zone_share: { has_roof: T.hasRoof, has_ground: T.hasGround, shared_slabs: T.sharedSlabs, window_perimeter_m: windowPerimeter, ...(exposed[zi] ? { exposed: exposed[zi]! } : {}) },
    }))
    return { volume, inf, areaUA, br }
  })
  // Brief 123 P4: an unconditioned loft is an adjacent unconditioned space (ISO 13789:2017 6.4): each room's ceiling loss
  // is H_iu·b·(θ_i − θ_e) with b = H_ue / (H_iu + H_ue); H_iu all the ceilings under the loft, H_ue the loft's fabric,
  // bridging and air to outside. Solar and sky on the loft's slopes are not counted (b without solar), and noted.
  const loftB = new Map<number, { b: number; Hue: number }>()
  doc.zones.forEach((z, li) => {
    if (z.conditioning !== 'unconditioned') return
    const Hiu = ceilings.filter((c) => c.loft === li).reduce((s, c) => s + c.h, 0)
    const Hue = pre[li].areaUA + pre[li].br.total_w_per_k + pre[li].inf.h_w_per_k
    loftB.set(li, { b: Hiu + Hue > 0 ? Hue / (Hiu + Hue) : 1, Hue })
  })
  for (const c of ceilings) Z[c.room].lossLines.push({ term: 'interzone', surface_id: c.surface_id, h: c.h * loftB.get(c.loft)!.b, ground: false })
  if (loftB.size) notes.push('An unheated loft is taken by ISO 13789\'s adjustment factor: solar on a cold roof\'s slopes is not counted in this estimate.')
  const roomTheta = (zi: number) => doc.zones[zi].setpoints.heat_c ?? doc.zones[zi].setpoints.cool_c
  type MonthData = { qhtH: number; qhtC: number; qgn: number; h: number }
  const pending = new Map<number, { mo: MonthData[]; cm: number; heatC: number | null; coolC: number | null; add: (term: BreakdownLine['term'], surface_id: string | null, kwh: number, extra?: Partial<BreakdownLine>) => void }>()
  const P0 = MONTHLY_CONSTANTS
  const zones: (MonthlyZone & { lines?: Map<string, BreakdownLine> })[] = doc.zones.map((zone, zi) => {
    const T = Z[zi], path = `zones[${zi}]`
    const { volume, inf, br } = pre[zi]
    const areaUA = pre[zi].areaUA
    if (zone.conditioning === 'unconditioned') {
      // The loft: no heating or cooling; what arrives through the ceilings leaves through its own lines, by conductance.
      const { Hue } = loftB.get(zi)!
      const mine = ceilings.filter((c) => c.loft === zi)
      const lines = new Map<string, BreakdownLine>()
      const add = (term: BreakdownLine['term'], surface_id: string | null, kwh: number) => {
        const k = `${term}|${surface_id}`
        const l = lines.get(k) ?? { term, surface_id, kwh: 0 }
        l.kwh += kwh; lines.set(k, l)
      }
      for (let m = 0; m < 12; m++) {
        const n = W.hours[m]
        if (n === 0) continue
        let qin = 0
        for (const c of mine) {
          const th = roomTheta(c.room)
          if (th == null) continue
          const q = c.h * loftB.get(zi)!.b * (th - W.theta_e[m]) * n
          add('interzone', c.surface_id, q / 1000); qin += q
        }
        const share = Hue > 0 ? qin / Hue / 1000 : 0
        for (const l of T.lossLines) add(l.term, l.surface_id, -l.h * share)
        add('bridging', null, -br.total_w_per_k * share)
        add('infiltration', null, -inf.h_w_per_k * share)
      }
      return {
        zone_id: zone.id, floor_m2: 0, heating_kwh: 0, cooling_kwh: 0, monthly: { heating_kwh: zeros(), cooling_kwh: zeros() },
        breakdown: [...lines.values()], h_tr_w_per_k: areaUA + br.total_w_per_k, h_ve_w_per_k: inf.h_w_per_k, c_m_j_per_k: 0, tau_h: 0,
      }
    }
    // Air-side lines, with the vents' conductance at each month's mean wind.
    const ventH = W.wind.map((v) => K.rho_c_air * T.vents * v)
    // Interior solar: the hourly run's split (network.ts "Solar inside each zone"), applied to the month's diffuse and
    // to the beam reflected off the floor. What leaves through the windows is a line, and so is what the panes absorb
    // from inside and pass back to the room.
    const Atot = T.inside.reduce((s, f) => s + f.area, 0)
    let den = 1, lostF = 0, paneF = 0, beamRefl = 0
    if (Atot > 0) {
      den = 1 - T.inside.reduce((s, f) => s + (f.area / Atot) * (f.window ? 1 - f.window.t - f.window.a : 1 - (f.alpha ?? 1)), 0)
      for (const f of T.inside) if (f.window) { lostF += (f.area / Atot) * f.window.t / den; paneF += (f.area / Atot) * f.window.a * (1 - f.window.n) / den }
      const fl = T.inside.filter((f) => f.floor && !f.window), aF = fl.reduce((s, f) => s + f.area, 0)
      for (const f of fl) beamRefl += (f.area / aF) * (1 - (f.alpha ?? 1))
      if (!(aF > 0)) beamRefl = 1
    }
    if (options.glazing_solar === 'optical') {
      // Diffuse = transmitted − beam; the beam reaches the room's diffuse field only as the floor's reflection.
      const toDiffuse = T.tr.map((t, m) => t - T.beam[m] + T.beam[m] * beamRefl)
      T.gainLines.push({ term: 'solar_lost_through_glazing', surface_id: null, wh: toDiffuse.map((d) => -d * (lostF + paneF)) })
    }
    for (const g of gains[zi]?.gains ?? []) {
      const wh = zeros()
      for (let h = 0; h < weather.hours.count; h++) wh[weather.hours.month[h] - 1] += g.w[h]
      T.gainLines.push({ term: `${g.kind}_gains` as BreakdownLine['term'], surface_id: null, profile_id: g.profile_id, wh })
    }

    // The ceilings to a loft (interzone lines, already × b) are part of H_tr for the time constant.
    const Htr = areaUA + br.total_w_per_k + T.lossLines.filter((l) => l.term === 'interzone').reduce((s, l) => s + l.h, 0)
    // The hourly run's air node: the air and the zone's stated internal capacity (furniture, partitions not drawn).
    const cm = T.cm + K.rho_c_air * volume + zone.internal_heat_capacity_j_per_k_m2 * zone.area_m2
    const heatC = zone.setpoints.heat_c, coolC = zone.setpoints.cool_c
    const lines = new Map<string, BreakdownLine>()
    const add = (term: BreakdownLine['term'], surface_id: string | null, kwh: number, extra: Partial<BreakdownLine> = {}) => {
      const k = `${term}|${surface_id}|${extra.profile_id ?? ''}|${extra.ventilation_id ?? ''}`
      const l = lines.get(k) ?? { term, surface_id, ...extra, kwh: 0 }
      l.kwh += kwh
      lines.set(k, l)
    }
    let tauH = 0
    const mo: MonthData[] = []
    for (let m = 0; m < 12; m++) {
      const n = W.hours[m]
      if (n === 0) { mo.push({ qhtH: 0, qhtC: 0, qgn: 0, h: 0 }); continue }
      const te = W.theta_e[m], Hve = inf.h_w_per_k + ventH[m] + mech[zi]!.reduce((t, v) => t + v.sumH[m]! / n, 0)
      const HtrM = Htr + T.lossLines.reduce((t, l) => t + (l.hm ? l.hm[m]! - l.h : 0), 0)
      const tau = cm / 3600 / (HtrM + Hve)
      tauH += tau * n / weather.hours.count
      // Losses at a setpoint (positive Wh = heat out), by line.
      const lossAt = (theta: number) => {
        const out: { term: BreakdownLine['term']; surface_id: string | null; ventilation_id?: string; wh: number }[] = T.lossLines.map((l) => ({ term: l.term, surface_id: l.surface_id, wh: (l.hm ? l.hm[m]! : l.h) * (theta - (l.ground ? (l.tgm ? l.tgm[m]! : W.tg) : te)) * n }))
        out.push({ term: 'bridging', surface_id: null, wh: br.total_w_per_k * (theta - te) * n })
        out.push({ term: 'infiltration', surface_id: null, wh: inf.h_w_per_k * (theta - te) * n })
        out.push({ term: 'permanent_vents', surface_id: null, wh: ventH[m] * (theta - te) * n })
        for (const v of mech[zi]!) out.push({ term: 'mechanical_ventilation', surface_id: null, ventilation_id: v.id, wh: theta * v.sumH[m]! - v.sumHte[m]! })
        return out
      }
      const Qgn = T.gainLines.reduce((s, l) => s + l.wh[m], 0)
      const shown = heatC != null ? heatC : coolC
      if (shown == null) throw new ModelError('the monthly estimate needs a heating or cooling setpoint', `${path}.setpoints.heat_c`)
      const lossH = lossAt(shown)
      const QhtH = lossH.reduce((s, l) => s + l.wh, 0)
      const QhtC = coolC != null ? lossAt(coolC).reduce((s, l) => s + l.wh, 0) : 0
      mo.push({ qhtH: QhtH, qhtC: QhtC, qgn: Qgn, h: HtrM + Hve })
      for (const l of lossH) add(l.term, l.surface_id, -l.wh / 1000, l.ventilation_id ? { ventilation_id: l.ventilation_id } : {})
      for (const l of T.gainLines) add(l.term, l.surface_id, l.wh[m] / 1000, l.profile_id ? { profile_id: l.profile_id } : {})
    }
    const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)
    pending.set(zi, { mo, cm, heatC, coolC, add })
    return {
      zone_id: zone.id, floor_m2: zone.area_m2, heating_kwh: 0, cooling_kwh: 0,
      monthly: { heating_kwh: zeros(), cooling_kwh: zeros() }, breakdown: [] as BreakdownLine[], lines,
      h_tr_w_per_k: Htr, h_ve_w_per_k: inf.h_w_per_k + K.rho_c_air * T.vents * (sum(W.wind.map((v, m) => v * W.hours[m])) / weather.hours.count),
      c_m_j_per_k: cm, tau_h: tauH,
    }
  })

  // Zones worked together (options.coupling): rooms alone by default; with 'iso13790_zones', rooms that touch and whose
  // setpoints differ by no more than 4 K (ISO 13790:2008 6.3.2), joined room by room.
  const root = doc.zones.map((_, i) => i)
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)))
  if (options.coupling === 'iso13790_zones') {
    const range = new Map<number, { h: [number, number] | null; c: [number, number] | null }>()
    for (const [i, P] of pending) range.set(i, { h: P.heatC != null ? [P.heatC, P.heatC] : null, c: P.coolC != null ? [P.coolC, P.coolC] : null })
    const join = (a: [number, number] | null, b: [number, number] | null): [number, number] | null | false => {
      if ((a == null) !== (b == null)) return false
      if (a == null || b == null) return null
      const r: [number, number] = [Math.min(a[0], b[0]), Math.max(a[1], b[1])]
      return r[1] - r[0] <= 4 + 1e-9 ? r : false
    }
    for (const [a, b] of links) {
      if (!pending.has(a) || !pending.has(b)) continue
      const ra = find(a), rb = find(b)
      if (ra === rb) continue
      const A = range.get(ra)!, B = range.get(rb)!
      const h = join(A.h, B.h), c = join(A.c, B.c)
      if (h === false || c === false) continue
      root[rb] = ra
      range.set(ra, { h, c })
    }
  }
  const groups = new Map<number, number[]>()
  for (const i of pending.keys()) { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]) }
  if ([...groups.values()].some((g) => g.length > 1)) notes.push(`Rooms that touch and whose setpoints are within 4 K are worked as one zone (ISO 13790 6.3.2): ${groups.size} zones from ${pending.size} rooms. Heat between them is each room's "between rooms" line.`)
  for (const members of groups.values()) {
    const Ps = members.map((i) => pending.get(i)!)
    const cmG = Ps.reduce((s, P) => s + P.cm, 0)
    for (let m = 0; m < 12; m++) {
      if (W.hours[m] === 0) continue
      const hG = Ps.reduce((s, P) => s + P.mo[m]!.h, 0)
      const QhtH = Ps.reduce((s, P) => s + P.mo[m]!.qhtH, 0)
      const QhtC = Ps.reduce((s, P) => s + P.mo[m]!.qhtC, 0)
      const Qgn = Ps.reduce((s, P) => s + P.mo[m]!.qgn, 0)
      const tau = cmG / 3600 / hG
      const a = P0.a_0 + tau / P0.tau_0_h
      const heated = Ps[0]!.heatC != null, cooled = Ps[0]!.coolC != null
      let QH = 0, QC = 0, saved = 0, etaH = 1, etaC = 1
      if (heated && QhtH > 0) {
        etaH = util(Qgn / QhtH, a)
        const cont = Math.max(0, QhtH - etaH * Qgn)
        // The share of hours at the heating setpoint, weighted by each room's conductance.
        const fhr = Ps.reduce((s, P, k) => s + P.mo[m]!.h * atSetpoint[members[k]!]![m]!, 0) / hG
        const aRed = fhr >= 1 ? 1 : Math.max(fhr, Math.min(1, 1 - P0.b_red * (P0.tau_H0_h / tau) * (Qgn / QhtH) * (1 - fhr)))
        QH = aRed * cont
        saved = cont - QH
      }
      if (cooled) {
        etaC = QhtC > 0 && Qgn > 0 ? util(QhtC / Qgn, a) : 1
        QC = QhtC > 0 ? Math.max(0, Qgn - etaC * QhtC) : Math.max(0, Qgn - QhtC)
        if (!(Qgn > 0)) QC = Math.max(0, -QhtC)
      }
      // Shared back in proportion to what each room asks at the zone's utilisation.
      const share = (w: number[], total: number) => { const t = w.reduce((s, x) => s + x, 0); return w.map((x) => (t > 0 ? (total * x) / t : total / w.length)) }
      const hW = share(Ps.map((P) => Math.max(0, P.mo[m]!.qhtH - etaH * P.mo[m]!.qgn)), QH)
      const sW = share(Ps.map((P) => Math.max(0, P.mo[m]!.qhtH - etaH * P.mo[m]!.qgn)), saved)
      const cW = share(Ps.map((P) => Math.max(0, P.mo[m]!.qgn - etaC * P.mo[m]!.qhtC)), QC)
      // The zone's gain not used (Rule 9: it closes the zone's month), shared by each room's gains.
      const unused = QhtH - Qgn - QH - saved + QC
      const uW = Qgn > 0 ? Ps.map((P) => (unused * P.mo[m]!.qgn) / Qgn) : share(Ps.map((P) => Math.max(0, P.mo[m]!.qhtH)), unused)
      Ps.forEach((P, k) => {
        const zr = zones[members[k]!]!
        zr.monthly.heating_kwh[m] = hW[k]! / 1000
        zr.monthly.cooling_kwh[m] = cW[k]! / 1000
        P.add('heating', null, hW[k]! / 1000)
        if (sW[k]! > 0) P.add('intermittent_heating', null, sW[k]! / 1000)
        P.add('cooling', null, -cW[k]! / 1000)
        P.add('gains_not_used', null, uW[k]! / 1000)
        // What the room gives to (negative) or takes from the other rooms of its zone; the zone's lines sum to zero.
        const own = P.mo[m]!.qhtH - P.mo[m]!.qgn - hW[k]! - sW[k]! + cW[k]! - uW[k]!
        if (Ps.length > 1) P.add('interzone', null, own / 1000)
      })
    }
  }
  for (const z of zones as (MonthlyZone & { lines?: Map<string, BreakdownLine> })[]) {
    if (z.lines) { z.breakdown = [...z.lines.values()]; delete z.lines }
    z.heating_kwh = z.monthly.heating_kwh.reduce((s, x) => s + x, 0)
    z.cooling_kwh = z.monthly.cooling_kwh.reduce((s, x) => s + x, 0)
  }
  void Zn
  return { engine: 'monthly-static', method: 'ISO 52016-1 monthly quasi-steady', constants: MONTHLY_CONSTANTS, zones, notes, run_ms: now() - t0 }
}
