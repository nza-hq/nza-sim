/**
 * Brief 137: daylight-linked lighting. Daylight at reference points in a side-lit room, hour by hour, and the lighting
 * control that dims to it. The one place the daylight multiplier on a lighting profile is worked out (Rule 11): gains.ts
 * multiplies each lit hour's electricity by it before the gain fraction, so the heat gain and the electricity use the
 * same fraction, and Systems meters what gains.ts gives it.
 *
 * Method, "split-flux, CIE overcast sky" (stated in every result, `DAYLIGHT_METHOD`):
 *
 * 1. Sky component at each reference point: the CIE standard overcast sky, L(θ) = L_z (1 + 2 sin θ) / 3 (CIE S 011,
 *    Moon and Spencer), integrated over the window as seen from the point (BRE / CIBSE LG10 "sky component"), as a
 *    fraction SC of the unobstructed horizontal illuminance E_h = 7π L_z / 9. The window is the glass of the zone's
 *    window wall spread as one horizontal band between the stated sill and head, centred on the room; the points lie on
 *    the room's centre line at their stated distance from the window wall. Sky below the stated obstruction angle is
 *    blocked (an infinitely long obstruction parallel to the facade, seen at that angle from every point); the
 *    obstruction reflects nothing (EnergyPlus's default too, Engineering Reference 25.2 §7.2.7.1). The hour's sky
 *    component is τ × SC × the weather file's diffuse horizontal illuminance (EPW field 18 counted from 0 as epw.ts does, lux), τ = VT × maintenance.
 * 2. Internally reflected component, uniform in the room, the split-flux balance (Hopkinson, Longmore and Petherbridge
 *    1954; Lynes 1968; the same equation as EnergyPlus's, Eng. Ref. eq. 7.30):
 *      E_r = (Φ_FW ρ_FW + Φ_CW ρ_CW) / (A (1 − ρ))
 *    Φ_FW = τ A_g (E_v,sky + E_v,sun): the sky above the obstruction on the vertical glass (the CIE overcast sky's share
 *    of the hour's diffuse horizontal illuminance, 39.6 % unobstructed) and the sun's direct normal illuminance (EPW
 *    field 17, 0-based as epw.ts) × cos(incidence) when the sun is in front of the window and above the obstruction. Φ_CW = τ A_g ρ_g E_gh / 2,
 *    the ground (stated reflectance, lit by the global horizontal illuminance, EPW field 16) seen below the horizon.
 *    ρ_FW, ρ_CW: area-weighted reflectances below and above the window's mid-height; the glass is counted in the room at
 *    EnergyPlus's simple glazing back visible reflectance for its VT (Eng. Ref. eq. 7.148).
 * 3. Control at each point, EnergyPlus's Daylighting:Controls equations (Eng. Ref. eqs. 7.80 to 7.83):
 *    f_L = max(0, (E_set − E)/E_set); continuous, continuous-off, stepped (on-off is one step); the zone's multiplier
 *    M = Σ f_P f_Z + (1 − Σ f_Z).
 * 4. Optional occupancy sensing: EN 15193-1:2017's occupancy dependency factor F_O, stated on the lighting system,
 *    multiplies every lit hour on top (labelled; it is not derived here from absence factors).
 *
 * Limits (stated with the result): the sky has the overcast distribution every hour (the brighter sky near the sun on
 * clear days is not modelled); direct sun falling on a reference point is not counted; the glass's light transmittance
 * is its normal-incidence value at every angle; one window wall per room; split-flux assumes a room not much deeper than
 * about three times its height (EnergyPlus's own warning). Glare and blinds are not modelled.
 *
 * Nothing is filled in: every input is stated on the document or refused by its path.
 */
import type { ModelDocument } from '../schema/model'
import type { Weather } from './types'
import { solarTimeOffsetMin, sunPosition } from './solar'

export const DAYLIGHT_METHOD = 'split-flux, CIE overcast sky (BRE / CIBSE LG10; EnergyPlus split-flux balance)'
export const FO_METHOD = 'EN 15193-1:2017 occupancy dependency factor F_O, stated'

export class DaylightError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`); this.name = 'DaylightError' }
}

const DEG = Math.PI / 180
const MONTH_START_DAY = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
/** E_h of the CIE overcast sky per unit zenith luminance: 7π/9. */
const CIE_EH = (7 * Math.PI) / 9

// ── Gauss–Legendre on [a, b], composite, for the sky integrals ─────────────────────────────────────────────────────
const GL_X = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498, 0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363]
const GL_W = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620, 0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763]
function gauss(a: number, b: number, panels: number, f: (x: number) => number): number {
  if (!(b > a)) return 0
  const w = (b - a) / panels
  let s = 0
  for (let p = 0; p < panels; p++) {
    const m = a + (p + 0.5) * w
    for (let k = 0; k < 8; k++) s += GL_W[k] * f(m + 0.5 * w * GL_X[k])
  }
  return s * 0.5 * w
}

/**
 * Sky component of an unglazed vertical rectangle seen from a point on a horizontal plane, as a fraction of the
 * unobstructed horizontal illuminance. The point is at distance `d` in front of the window plane; the rectangle runs
 * from x0 to x1 along the wall (x = 0 opposite the point) and from z0 to z1 above the point's plane. Sky below
 * elevation `obstructionDeg` (a long obstruction parallel to the wall) is blocked: for that obstruction a ray is blocked
 * exactly when z/d < tan α, whatever x. `sky`: 'cie_overcast' or 'uniform'.
 */
export function skyComponent(d: number, x0: number, x1: number, z0: number, z1: number, obstructionDeg: number, sky: 'cie_overcast' | 'uniform' = 'cie_overcast'): number {
  const zl = Math.max(z0, 0, d * Math.tan(obstructionDeg * DEG))
  if (!(z1 > zl) || !(x1 > x0) || !(d > 0)) return 0
  const P = 24
  const inner = (z: number) => gauss(x0, x1, P, (x) => {
    const r2 = x * x + d * d + z * z, r = Math.sqrt(r2)
    const L = sky === 'uniform' ? 1 : (1 + (2 * z) / r) / 3
    return (L * z * d) / (r2 * r2)
  })
  const e = gauss(zl, z1, P, inner)
  return e / (sky === 'uniform' ? Math.PI : CIE_EH)
}

/** Vertical illuminance on unobstructed glass from the CIE overcast sky above the obstruction, ÷ E_h (0.396 unobstructed). */
export function verticalSkyFraction(obstructionDeg: number): number {
  const ta = Math.tan(obstructionDeg * DEG)
  const e = gauss(-Math.PI / 2, Math.PI / 2, 16, (phi) => {
    const lo = Math.atan(ta * Math.cos(phi))
    return Math.cos(phi) * gauss(lo, Math.PI / 2, 8, (el) => ((1 + 2 * Math.sin(el)) / 3) * Math.cos(el) * Math.cos(el))
  })
  return e / CIE_EH
}

/** EnergyPlus simple glazing: back (inside) visible reflectance from the visible transmittance (Eng. Ref. eq. 7.148). */
export function glassBackReflectance(vt: number): number {
  return -0.7409 * vt ** 3 + 1.6531 * vt ** 2 - 1.2299 * vt + 0.4547
}

// ── Control ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type DaylightControlKind = 'on_off' | 'continuous' | 'continuous_off' | 'stepped'
export interface ResolvedControl { kind: DaylightControlKind; min_power: number; min_light: number; steps: number }

/** Lighting input power fraction for daylight `e` against setpoint `eSet` (EnergyPlus eqs. 7.80 to 7.82). */
export function powerFraction(c: ResolvedControl, e: number, eSet: number): number {
  const fL = Math.max(0, (eSet - e) / eSet)
  if (c.kind === 'continuous' || c.kind === 'continuous_off') {
    if (fL < c.min_light) return c.kind === 'continuous' ? c.min_power : 0
    return (fL + (1 - fL) * c.min_power - c.min_light) / (1 - c.min_light)
  }
  const n = c.kind === 'on_off' ? 1 : c.steps
  if (fL <= 0) return 0
  if (fL >= 1) return 1
  return Math.min(1, (Math.floor(n * fL) + 1) / n)
}

// ── Inputs, resolved and checked ──────────────────────────────────────────────────────────────────────────────────

export interface RoomDaylight {
  zone_id: string
  /** Glass area of the window wall per storey, m², its band length, m, and the wall's azimuth, degrees. */
  glass_m2: number
  band_m: number
  azimuth_deg: number
  width_m: number
  depth_m: number
  height_m: number
  /** τ = VT × maintenance factor, and how VT was got. */
  tau: number
  vt: number
  vt_from: string
  obstruction_deg: number
  ground_reflectance: number
  /** Sky component of each reference point (fraction of E_h, unglazed), its share of the lighting, and its depth. */
  points: { depth_m: number; fraction: number; sc: number }[]
  /** Internally reflected: E_r = (Φ_FW ρ_FW + Φ_CW ρ_CW) / (A (1 − ρ)); kept as the three factors. */
  rho_fw: number
  rho_cw: number
  a_one_minus_rho: number
  /** E_v,sky / E_dh for the window above the obstruction. */
  f_vsky: number
}

/** The zone's daylight geometry, checked and worked out once (no hours). */
export function roomDaylight(doc: ModelDocument, zi: number): RoomDaylight {
  const zone = doc.zones[zi]
  const zp = `zones[${zi}].daylight`
  const dl = zone.daylight
  if (!dl) throw new DaylightError('required: the room\'s windows and depth for daylight dimming', zp)
  const name = zone.name || zone.id
  const storeys = zone.storeys
  const H = zone.height_m
  if (!(dl.depth_m > 0)) throw new DaylightError('must be above 0', `${zp}.depth_m`)
  if (!(dl.head_m > dl.sill_m)) throw new DaylightError('the head must be above the sill', `${zp}.head_m`)
  if (dl.head_m > H) throw new DaylightError(`the head (${dl.head_m} m) is above the storey height (${H} m)`, `${zp}.head_m`)
  if (!(dl.working_plane_m < dl.head_m)) throw new DaylightError('the working plane must be below the window head', `${zp}.working_plane_m`)
  const surfIdx = new Map(doc.surfaces.map((s, i) => [s.id, i]))
  let glass = 0, tauA = 0, vtA = 0, az: number | null = null
  const vtFrom = new Set<string>()
  dl.window_surface_ids.forEach((sid, j) => {
    const p = `${zp}.window_surface_ids[${j}]`
    const i = surfIdx.get(sid)
    if (i == null) throw new DaylightError(`no surface "${sid}"`, p)
    const s = doc.surfaces[i]
    if (s.kind !== 'glazing' || s.zone_a !== zone.id || s.zone_b !== 'outside') throw new DaylightError(`"${sid}" is not an outside window of ${name}`, p)
    if (Math.abs(s.tilt_deg - 90) > 1e-6) throw new DaylightError(`"${sid}" is not vertical: only side-lit rooms are modelled (no rooflights)`, p)
    if (s.azimuth_deg == null) throw new DaylightError('required', `surfaces[${i}].azimuth_deg`)
    if (az != null && Math.abs(s.azimuth_deg - az) > 1e-6) throw new DaylightError(`the windows face different ways (${az}° and ${s.azimuth_deg}°): one window wall per room is modelled`, p)
    az = s.azimuth_deg
    if (s.frame_fraction == null) throw new DaylightError('required: the frame\'s share, for the glass area', `surfaces[${i}].frame_fraction`)
    const a = (s.area_m2 * (1 - s.frame_fraction)) / storeys
    let vt: number
    const v = dl.visible_transmittance
    if ('stated' in v) { vt = v.stated; vtFrom.add('stated') }
    else {
      const g = s.construction_ref.g_value_override ?? s.g_value
      if (g == null) throw new DaylightError('required: the glazing\'s g, for its visible transmittance (VT = light-to-solar-gain ratio × g)', `surfaces[${i}].g_value`)
      vt = v.light_to_solar_gain * g
      vtFrom.add(`VT = ${v.light_to_solar_gain} × g (stated light-to-solar-gain ratio)`)
      if (!(vt <= 1)) throw new DaylightError(`gives VT ${vt.toFixed(3)} above 1 for "${sid}"`, `${zp}.visible_transmittance.light_to_solar_gain`)
    }
    glass += a; vtA += vt * a; tauA += vt * dl.maintenance_factor * a
  })
  if (!(glass > 0)) throw new DaylightError('the windows have no glass', `${zp}.window_surface_ids`)
  const vt = vtA / glass, tau = tauA / glass
  const W = zone.area_m2 / storeys / dl.depth_m
  const band = glass / (dl.head_m - dl.sill_m)
  if (band > W + 1e-9) throw new DaylightError(`the glass (${glass.toFixed(2)} m² a storey) between sill and head is a band ${band.toFixed(2)} m long, wider than the room (${W.toFixed(2)} m = floor area ÷ depth)`, `${zp}.depth_m`)
  const sumF = dl.reference_points.reduce((s, p) => s + p.fraction, 0)
  if (sumF > 1 + 1e-9) throw new DaylightError(`the reference points control ${sumF} of the lighting, more than all of it`, `${zp}.reference_points`)
  const points = dl.reference_points.map((p, k) => {
    if (!(p.depth_m > 0 && p.depth_m < dl.depth_m)) throw new DaylightError(`must be inside the room (0 to ${dl.depth_m} m from the window wall)`, `${zp}.reference_points[${k}].depth_m`)
    return { depth_m: p.depth_m, fraction: p.fraction, sc: skyComponent(p.depth_m, -band / 2, band / 2, dl.sill_m - dl.working_plane_m, dl.head_m - dl.working_plane_m, dl.obstruction_deg) }
  })
  // Split-flux reflectances (the glass counted at its back visible reflectance).
  const r = dl.reflectance, rg = glassBackReflectance(vt)
  const Af = W * dl.depth_m, P = 2 * (W + dl.depth_m), zm = (dl.sill_m + dl.head_m) / 2
  const wallLo = P * zm - glass / 2, wallHi = P * (H - zm) - glass / 2
  const rho_fw = (Af * r.floor + wallLo * r.walls + (glass / 2) * rg) / (Af + P * zm)
  const rho_cw = (Af * r.ceiling + wallHi * r.walls + (glass / 2) * rg) / (Af + P * (H - zm))
  const A = 2 * Af + P * H
  const rho = (Af * r.floor + Af * r.ceiling + (P * H - glass) * r.walls + glass * rg) / A
  return {
    zone_id: zone.id, glass_m2: glass, band_m: band, azimuth_deg: az!, width_m: W, depth_m: dl.depth_m, height_m: H,
    tau, vt, vt_from: [...vtFrom].join('; '), obstruction_deg: dl.obstruction_deg, ground_reflectance: dl.ground_reflectance,
    points, rho_fw, rho_cw, a_one_minus_rho: A * (1 - rho), f_vsky: verticalSkyFraction(dl.obstruction_deg),
  }
}

/** Internally reflected illuminance per lux of diffuse horizontal under an overcast sky (no sun; ground lit by E_dh). */
export function overcastIrcFraction(room: RoomDaylight): number {
  return (room.tau * room.glass_m2 * (room.f_vsky * room.rho_fw + (room.ground_reflectance / 2) * room.rho_cw)) / room.a_one_minus_rho
}

/**
 * Hourly daylight illuminance at each reference point, lux. Needs the weather file's illuminance (EPW fields 16 to 18)
 * and its location for the sun (apparent solar time, the hour's mid-point, the actual day, as the run's solar options).
 */
export function hourlyDaylight(room: RoomDaylight, hours: Weather['hours'], header: Weather['header']): { points: Float64Array[]; reflected: Float64Array } {
  const n = hours.count
  const gh = hours.global_horizontal_illuminance, dn = hours.direct_normal_illuminance, dh = hours.diffuse_horizontal_illuminance
  if (!gh || !dn || !dh) throw new DaylightError('the weather file has no illuminance (EPW fields 16 to 18), which daylight dimming needs', 'weather')
  const points = room.points.map(() => new Float64Array(n))
  const reflected = new Float64Array(n)
  const gw = room.azimuth_deg * DEG, ta = Math.tan(room.obstruction_deg * DEG)
  const k = room.tau * room.glass_m2 / room.a_one_minus_rho
  for (let h = 0; h < n; h++) {
    const Edh = dh[h], Ebn = dn[h], Egh = gh[h]
    if (!Number.isFinite(Edh) || !Number.isFinite(Ebn) || !Number.isFinite(Egh)) throw new DaylightError(`the weather file's illuminance is missing on ${hours.month[h]}/${hours.day[h]} hour ${hours.hour[h]}`, 'weather')
    if (Edh <= 0 && Ebn <= 0 && Egh <= 0) continue
    let evSun = 0
    if (Ebn > 0) {
      const doy = MONTH_START_DAY[hours.month[h] - 1] + hours.day[h]
      const p = sunPosition(header.latitude, doy, hours.hour[h] - 0.5 + solarTimeOffsetMin(doy, header.longitude, header.time_zone) / 60)
      if (p.above_horizon) {
        const dAz = p.azimuth - gw
        const cosI = Math.cos(p.altitude) * Math.cos(dAz)
        if (cosI > 0 && Math.tan(p.altitude) > ta * Math.cos(dAz)) evSun = Ebn * cosI
      }
    }
    const er = k * ((room.f_vsky * Edh + evSun) * room.rho_fw + (room.ground_reflectance * Egh / 2) * room.rho_cw)
    reflected[h] = er
    room.points.forEach((p, j) => { points[j][h] = room.tau * p.sc * Edh + er })
  }
  return { points, reflected }
}

// ── The lighting system's controls on a zone ──────────────────────────────────────────────────────────────────────

export interface ZoneLightingControl {
  /** The daylight control, resolved; null: none. */
  daylight: (ResolvedControl & { setpoint: { lux: number } | 'space_lux'; path: string }) | null
  /** F_O, stated; null: none. */
  fo: number | null
  group_ids: string[]
}

/** The controls on the enabled lighting systems serving zone `zi`. Systems that differ are refused (one control per room). */
export function zoneLightingControl(doc: ModelDocument, zi: number): ZoneLightingControl {
  const zone = doc.zones[zi]
  const gs = doc.system_groups.map((g, i) => ({ g, i })).filter(({ g }) => g.enabled && g.service === 'lighting' && g.zones.includes(zone.id))
  const none: ZoneLightingControl = { daylight: null, fo: null, group_ids: gs.map(({ g }) => g.id) }
  if (gs.length === 0) return none
  const key = ({ g }: { g: (typeof gs)[number]['g'] }) => JSON.stringify([g.daylight_control ?? null, g.occupancy_factor_fo ?? null])
  const other = gs.find((x) => key(x) !== key(gs[0]))
  if (other) throw new DaylightError(`the lighting systems in ${zone.name || zone.id} have different controls, which is not modelled: give them the same`, `system_groups[${other.i}].daylight_control`)
  const { g, i } = gs[0]
  const p = `system_groups[${i}]`
  const fo = g.occupancy_factor_fo ?? null
  const c = g.daylight_control ?? null
  if (c == null) return { ...none, fo }
  const cp = `${p}.daylight_control`
  let min_power = 0, min_light = 0, steps = 1
  if (c.kind === 'continuous' || c.kind === 'continuous_off') {
    if (c.min_power_fraction == null) throw new DaylightError('required: the least input power fraction when dimmed (EnergyPlus "Minimum Input Power Fraction")', `${cp}.min_power_fraction`)
    if (c.min_light_fraction == null) throw new DaylightError('required: the least light output fraction when dimmed (EnergyPlus "Minimum Light Output Fraction")', `${cp}.min_light_fraction`)
    if (!(c.min_light_fraction < 1)) throw new DaylightError('must be below 1', `${cp}.min_light_fraction`)
    min_power = c.min_power_fraction; min_light = c.min_light_fraction
  } else if (c.kind === 'stepped') {
    if (c.steps == null) throw new DaylightError('required: the number of steps, excluding off', `${cp}.steps`)
    steps = c.steps
  }
  return { daylight: { kind: c.kind, min_power, min_light, steps, setpoint: c.setpoint, path: cp }, fo, group_ids: none.group_ids }
}

/** The zone multiplier on lighting power each hour, M = Σ f_P f_Z + (1 − Σ f_Z) (EnergyPlus eq. 7.83). */
export function daylightMultiplier(room: RoomDaylight, illum: Float64Array[], c: ResolvedControl, eSet: number): Float64Array {
  const n = illum[0]?.length ?? 0
  const sumF = room.points.reduce((s, p) => s + p.fraction, 0)
  const m = new Float64Array(n)
  for (let h = 0; h < n; h++) {
    let v = 1 - sumF
    room.points.forEach((p, j) => { v += p.fraction * powerFraction(c, illum[j][h], eSet) })
    m[h] = v
  }
  return m
}

/** The controls as applied to one lighting profile in one zone: what gains.ts multiplies by, and its labels. */
export interface AppliedLightingControl {
  /** Daylight multiplier each hour (null: no daylight control). */
  daylight_multiplier: Float64Array | null
  /** F_O (null: none). */
  fo: number | null
  /** Label shown with the lighting result, e.g. "daylight dimming, split-flux …, continuous to 500 lux". */
  label: string
  /** Setpoint used, lux (null: no daylight control). */
  setpoint_lux: number | null
  control_kind: DaylightControlKind | null
}

/** One label for a control, for the result and the panel. */
export function controlLabel(kind: DaylightControlKind | null, setpointLux: number | null, fo: number | null): string {
  const parts: string[] = []
  if (kind) parts.push(`daylight dimming, ${DAYLIGHT_METHOD}, ${kind.replace('_', '-')} to ${setpointLux} lux`)
  if (fo != null) parts.push(`occupancy sensing, ${FO_METHOD} = ${fo}`)
  return parts.join('; ')
}

/**
 * Savings of a lighting gain whose controls were applied (gains.ts keeps the undimmed electricity): kWh a year without
 * controls, taken off by daylight dimming, taken off by occupancy sensing, and left. The one read (Rule 9 lines).
 */
export function lightingControlKwh(undimmed: Float64Array, daylight: Float64Array | null, fo: number | null): { undimmed_kwh: number; daylight_saving_kwh: number; occupancy_saving_kwh: number; kwh: number } {
  let u = 0, d = 0
  for (let h = 0; h < undimmed.length; h++) { u += undimmed[h]; d += undimmed[h] * (daylight ? daylight[h] : 1) }
  const f = fo ?? 1
  return { undimmed_kwh: u / 1000, daylight_saving_kwh: (u - d) / 1000, occupancy_saving_kwh: (d - d * f) / 1000, kwh: (d * f) / 1000 }
}
