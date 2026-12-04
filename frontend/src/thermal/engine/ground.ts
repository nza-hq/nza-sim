/**
 * Heat transfer via the ground by ISO 13370:2017 (Brief 133).
 *
 * Source: ISO 13370:2017 "Thermal performance of buildings, Heat transfer via the ground, Calculation methods".
 * Clause numbers are the 2017 edition's: 6.4.1 and Table 7 (soil), 6.4.3 (surface resistances), 6.7.1 (B'), 6.7.2
 * (equivalent thickness), 7.1 (slab on ground), 7.2 (suspended floor), Annex C (heat flow rate, monthly), Annex D
 * (edge insulation), Annex F (application to dynamic calculation programmes: the 0.5 m soil layer and the virtual
 * layer), Annex H (periodic coefficients). The standard's text was not available to this build; the equations are the
 * standard's published forms as written out in docs/briefs/active/133_ground-iso13370.md, each one refereed by the hand
 * calculation in __tests__/brief133_ground.test.ts and against EnergyPlus's own two-dimensional ground model
 * (Foundation:Kiva) in docs/audit/133/referee.md.
 *
 * What it gives the engines: for each ground floor, an equivalent construction (its own layers, 0.5 m of soil and a
 * massless virtual layer, so its steady U is ISO 13370's U) and a virtual ground temperature for each month at the
 * construction's outer face, θ_vi,m = θ̄_i − Φ_m / H_g, so its monthly heat flow is ISO 13370's monthly heat flow
 * (Annex F). With the internal temperature taken as constant (θ̂_i = 0) θ̄_i cancels:
 *     θ_vi,m = θ̄_e − (H_pe / H_g) · θ̂_e · cos(2π (m − τ − β) / 12)
 * written so the heat flow lags the outdoor temperature by β months, τ the coldest month.
 *
 * Built: slab on ground (7.1) with or without edge insulation (Annex D), its periodic coefficients and phase lag
 * (Annex H, Annex C); suspended floors (7.2), steady only. Not built, refused by name: heated, unheated and partly heated
 * basements (7.3 to 7.5), a ground surface that is not a floor (a basement wall). Not built, listed in `not_modelled`:
 * Annex E (edge and central regions per room: every floor carries the building's per-m² U), the internal temperature's
 * annual swing (H_pi reported, not used), ground water (6.6.4), the suspended floor's periodic part (its virtual
 * temperature is the annual mean outdoor temperature all year).
 */
import { iso6946Films, opaqueElement, type ConstructionBody, type Layer } from './elements'
import type { Weather } from './types'
import type { ModelDocument } from '../schema/model'

export class GroundError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`); this.name = 'GroundError' }
}

/** ISO 13370:2017 Table 7: thermal properties of the ground (λ W/mK, ρc J/m³K). */
export const ISO13370_SOILS = {
  clay_silt: { label: 'clay or silt', lambda: 1.5, rho_c: 3.0e6 },
  sand_gravel: { label: 'sand or gravel', lambda: 2.0, rho_c: 2.0e6 },
  rock: { label: 'homogeneous rock', lambda: 3.5, rho_c: 2.0e6 },
} as const
export type SoilKey = keyof typeof ISO13370_SOILS

/** ISO 13370:2017 fixed values: surface resistances (6.4.3, floors), the soil layer of Annex F, seconds in a year (Annex H). */
export const ISO13370_CONSTANTS = {
  R_si_floor: 0.17,
  R_se: 0.04,
  soil_layer_m: 0.5,
  year_s: 3.15e7,
} as const

const K = ISO13370_CONSTANTS

/** 6.7.1: characteristic dimension B' = A / (0.5 P). */
export function characteristicDimension(area_m2: number, perimeter_m: number): number {
  return area_m2 / (0.5 * perimeter_m)
}

/** 6.7.2: total equivalent thickness d_t = w + λ (R_si + R_f + R_se). */
export function equivalentThickness(w_m: number, lambda: number, r_f: number): number {
  return w_m + lambda * (K.R_si_floor + r_f + K.R_se)
}

/** 7.1: slab-on-ground U₀ from λ, B' and d_t. */
export function slabU(lambda: number, b_prime: number, d_t: number): { u: number; branch: 'd_t < B\'' | 'd_t ≥ B\'' } {
  if (d_t < b_prime) return { u: ((2 * lambda) / (Math.PI * b_prime + d_t)) * Math.log((Math.PI * b_prime) / d_t + 1), branch: "d_t < B'" }
  return { u: lambda / (0.457 * b_prime + d_t), branch: "d_t ≥ B'" }
}

export interface EdgeInsulation { orientation: 'horizontal' | 'vertical'; width_or_depth_m: number; resistance_m2k_per_w: number; thickness_m: number }

/** Annex D: d' = λ R' with R' = R_n − d_n/λ, and ΔΨ for horizontal (D) or vertical (2D) edge insulation. */
export function edgePsi(lambda: number, d_t: number, e: EdgeInsulation): { d_prime: number; psi: number } {
  const d_prime = lambda * (e.resistance_m2k_per_w - e.thickness_m / lambda)
  const D = e.orientation === 'horizontal' ? e.width_or_depth_m : 2 * e.width_or_depth_m
  const psi = (-lambda / Math.PI) * (Math.log(D / d_t + 1) - Math.log(D / (d_t + d_prime) + 1))
  return { d_prime, psi }
}

/** Annex H: periodic penetration depth δ = √(3.15·10⁷ λ / (π ρc)), m. */
export function penetrationDepth(lambda: number, rho_c: number): number {
  return Math.sqrt((K.year_s * lambda) / (Math.PI * rho_c))
}

/**
 * Annex H, slab on ground: H_pi, H_pe and the phase shifts α, β (months). With edge insulation H_pe weights the
 * insulated and the bare edge by e^(−D'/δ), D' = D (horizontal) or 2D (vertical); β keeps the bare slab's form (d_t).
 */
export function slabPeriodic(args: { lambda: number; rho_c: number; area_m2: number; perimeter_m: number; d_t: number; edge: { d_prime: number; D: number } | null }) {
  const { lambda, area_m2: A, perimeter_m: P, d_t, edge } = args
  const delta = penetrationDepth(lambda, args.rho_c)
  const H_pi = A * (lambda / delta) * Math.sqrt(2 / ((1 + d_t / delta) ** 2 + 1))
  const bare = Math.log(delta / d_t + 1)
  const H_pe = edge
    ? 0.37 * P * lambda * ((1 - Math.exp(-edge.D / delta)) * Math.log(delta / (d_t + edge.d_prime) + 1) + Math.exp(-edge.D / delta) * bare)
    : 0.37 * P * lambda * bare
  const alpha = 1.5 - (12 / (2 * Math.PI)) * Math.atan(d_t / (d_t + delta))
  const beta = 1.5 - 0.42 * Math.log(delta / (d_t + 1))
  return { delta, H_pi, H_pe, alpha_months: alpha, beta_months: beta }
}

export interface Suspended { void_height_m: number; void_wall_u_w_per_m2k: number; vent_area_per_perimeter_m2_per_m: number; wind_speed_m_s: number | null; wind_shield_factor: number; void_ground_resistance_m2k_per_w: number }

/**
 * 7.2: suspended floor. U = 1 / (1/U_f + 1/(U_g + U_x)), U_f the deck (R_si both faces), U_g the slab formula on the
 * void's floor with d_g = w + λ (R_si + R_g + R_se), U_x = 2 h U_w / B' + 1450 ε v f_w / B'.
 */
export function suspendedU(args: { lambda: number; b_prime: number; w_m: number; r_deck: number; s: Suspended; v_m_s: number }) {
  const { lambda, b_prime, s } = args
  const u_f = 1 / (K.R_si_floor + args.r_deck + K.R_si_floor)
  const d_g = args.w_m + lambda * (K.R_si_floor + s.void_ground_resistance_m2k_per_w + K.R_se)
  const u_g = ((2 * lambda) / (Math.PI * b_prime + d_g)) * Math.log((Math.PI * b_prime) / d_g + 1)
  const u_x = (2 * s.void_height_m * s.void_wall_u_w_per_m2k) / b_prime + (1450 * s.vent_area_per_perimeter_m2_per_m * args.v_m_s * s.wind_shield_factor) / b_prime
  return { u: 1 / (1 / u_f + 1 / (u_g + u_x)), u_f, u_g, u_x, d_g }
}

/** The outdoor annual cycle Annex C reads: monthly means, the annual mean, the amplitude (half max − min) and the coldest month τ (1–12). */
export function outdoorCycle(weather: Weather) {
  const H = weather.hours.count
  const sum = new Array(12).fill(0), n = new Array(12).fill(0)
  let all = 0
  for (let h = 0; h < H; h++) { const m = weather.hours.month[h] - 1; sum[m] += weather.hours.dry_bulb[h]; n[m]++; all += weather.hours.dry_bulb[h] }
  const monthly = sum.map((s, m) => (n[m] ? s / n[m] : NaN))
  if (monthly.some((x) => !Number.isFinite(x))) throw new GroundError('the weather file must cover all twelve months for ISO 13370\'s monthly method', 'weather')
  const mean = all / H
  const lo = Math.min(...monthly), hi = Math.max(...monthly)
  return { monthly_c: monthly, hours: n as number[], mean_c: mean, amplitude_k: (hi - lo) / 2, coldest_month: monthly.indexOf(lo) + 1 }
}

/** Annex C: the monthly heat flow, W, with θ̂_i = 0: Φ_m = H_g (θ̄_i − θ̄_e) + H_pe θ̂_e cos(2π (m − τ − β)/12). */
export function monthlyHeatFlow(H_g: number, H_pe: number, beta: number, theta_i: number, ext: { mean_c: number; amplitude_k: number; coldest_month: number }, m: number): number {
  return H_g * (theta_i - ext.mean_c) + H_pe * ext.amplitude_k * Math.cos((2 * Math.PI * (m - ext.coldest_month - beta)) / 12)
}

/** Annex F: the virtual temperature θ_vi,m = θ̄_e − (H_pe/H_g) θ̂_e cos(2π (m − τ − β)/12) for m = 1…12. */
export function virtualTemperatures(H_g: number, H_pe: number, beta: number, ext: { mean_c: number; amplitude_k: number; coldest_month: number }): number[] {
  return Array.from({ length: 12 }, (_, i) => ext.mean_c - (H_pe / H_g) * ext.amplitude_k * Math.cos((2 * Math.PI * (i + 1 - ext.coldest_month - beta)) / 12))
}

/**
 * The exposed perimeter of a set of floor polygons together, m: each polygon's edges less the parts that lie on
 * another polygon's edge (a wall between two ground-floor rooms is not exposed).
 */
export function exposedPerimeter(polygons: [number, number][][]): number {
  const edges: [number, number, number, number][][] = polygons.map((p) => p.map((a, i) => { const b = p[(i + 1) % p.length]; return [a[0], a[1], b[0], b[1]] }))
  let total = 0
  edges.forEach((es, pi) => {
    for (const [ax, ay, bx, by] of es) {
      const L = Math.hypot(bx - ax, by - ay)
      if (!(L > 0)) continue
      const ux = (bx - ax) / L, uy = (by - ay) / L
      let shared = 0
      edges.forEach((os, qi) => {
        if (qi === pi) return
        for (const [cx, cy, dx, dy] of os) {
          // Collinear: both ends of the other edge on this edge's line (within 1 mm).
          const dc = (cx - ax) * uy - (cy - ay) * ux, dd = (dx - ax) * uy - (dy - ay) * ux
          if (Math.abs(dc) > 1e-3 || Math.abs(dd) > 1e-3) continue
          const tc = (cx - ax) * ux + (cy - ay) * uy, td = (dx - ax) * ux + (dy - ay) * uy
          shared += Math.max(0, Math.min(L, Math.max(tc, td)) - Math.max(0, Math.min(tc, td)))
        }
      })
      total += Math.max(0, L - shared)
    }
  })
  return total
}

export type GroundConfig = Extract<ModelDocument['building']['site']['ground'], { method: 'iso13370' }>

export interface GroundFloor {
  surface_id: string
  zone_id: string
  area_m2: number
  /** The floor's own U (its layers, or stated U, and finish; ISO 6946 against the ground, R_se 0), W/m²K. */
  u_layers_w_per_m2k: number
  /** R_f: the floor's resistance without films, m²K/W. */
  r_floor_m2k_per_w: number
  d_t_m: number
  branch: string
  /** ISO 13370's U for this floor (with the edge's ΔΨ spread over the building's floor), W/m²K: the effective U. */
  u_iso_w_per_m2k: number
  h_g_w_per_k: number
  h_pe_w_per_k: number
  h_pi_w_per_k: number | null
  beta_months: number | null
  alpha_months: number | null
  delta_m: number
  /** Annex F: the soil layer's thickness (0.5 m, thinner where the virtual layer would go below zero), and the virtual layer's R. */
  soil_layer_m: number
  r_virtual_m2k_per_w: number
  /** The virtual ground temperature, January to December, °C. */
  theta_virtual_c: number[]
  /** Suspended floors: the deck, void floor and void-to-outside parts (7.2). */
  suspended?: { u_f: number; u_g: number; u_x: number; d_g: number }
  /** The layers the equivalent construction puts outside the floor's own (against the ground first). */
  outer_layers: Layer[]
}

/** The run's one `ground` block (Rule 11): how the ground was worked out, with its sources. */
export interface GroundResult {
  method: 'iso13370'
  standard: 'ISO 13370:2017'
  /** e.g. "ISO 13370, B' = 12.3 m, clay or silt (Table 7)". */
  label: string
  floor_type: 'slab_on_ground' | 'suspended'
  area_m2: number
  exposed_perimeter_m: number
  perimeter_source: 'geometry' | 'stated'
  b_prime_m: number
  soil: { key: SoilKey | 'stated'; label: string; lambda_w_per_mk: number; rho_c_j_per_m3k: number; source: string }
  wall_thickness_m: number
  wall_thickness_source: 'stated' | 'outside walls'
  edge_insulation: (EdgeInsulation & { d_prime_m: number; psi_w_per_mk: number }) | null
  wind_speed_m_s: number | null
  outdoor: { mean_c: number; amplitude_k: number; coldest_month: number; monthly_c: number[] }
  floors: GroundFloor[]
  not_modelled: string[]
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4

/**
 * The building's ground by ISO 13370, or null under 'annual_mean_outdoor' (today's method, unchanged). `finish` reads a
 * surface's inside finish layers from the library (model.ts finishLayers, passed in to keep this file free of model.ts).
 */
export function groundPlan(doc: ModelDocument, weather: Weather, library: Record<string, ConstructionBody>, finish: (ref: { key: string } | null | undefined, path: string) => Layer[]): GroundResult | null {
  const g = doc.building.site.ground
  if (g.method === 'annual_mean_outdoor') return null
  const gp = 'building.site.ground'
  if (g.method !== 'iso13370') throw new GroundError(`unknown method ${JSON.stringify((g as { method: unknown }).method)}`, `${gp}.method`)
  if (g.floor_type === 'heated_basement' || g.floor_type === 'unheated_basement') throw new GroundError('basements (ISO 13370 7.3 to 7.5) are not built yet: use slab_on_ground or suspended', `${gp}.floor_type`)

  // Soil (6.4.1, Table 7) or stated.
  const soil = typeof g.soil === 'string'
    ? { key: g.soil, label: ISO13370_SOILS[g.soil].label, lambda_w_per_mk: ISO13370_SOILS[g.soil].lambda, rho_c_j_per_m3k: ISO13370_SOILS[g.soil].rho_c, source: 'ISO 13370:2017 Table 7' }
    : { key: 'stated' as const, label: 'stated soil', lambda_w_per_mk: g.soil.conductivity_w_per_mk, rho_c_j_per_m3k: g.soil.heat_capacity_j_per_m3k, source: 'stated' }
  const lambda = soil.lambda_w_per_mk

  // The ground floors.
  const zoneOf = new Map<string, number>()
  doc.zones.forEach((z, zi) => z.surfaces.forEach((id) => { if (!zoneOf.has(id)) zoneOf.set(id, zi) }))
  const floors = doc.surfaces.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === 'ground' && s.zone_b === 'ground' && s.area_m2 > 0)
  if (!floors.length) throw new GroundError('ISO 13370 is chosen but the building has no surface on the ground', `${gp}.method`)
  for (const { s, i } of floors) {
    if (Math.abs(s.tilt_deg - 180) > 1) throw new GroundError(`a surface on the ground at tilt ${s.tilt_deg}° is a basement wall; ISO 13370's basements (7.3) are not built yet`, `surfaces[${i}].tilt_deg`)
  }
  const A = floors.reduce((t, { s }) => t + s.area_m2, 0)

  // Exposed perimeter: stated, or the ground-floor rooms' polygons together.
  let P: number, perimeter_source: 'geometry' | 'stated'
  if (g.exposed_perimeter_m != null) { P = g.exposed_perimeter_m; perimeter_source = 'stated' } else {
    const zs = [...new Set(floors.map(({ s }) => zoneOf.get(s.id)!))]
    P = exposedPerimeter(zs.map((zi) => doc.zones[zi].polygon as [number, number][]))
    perimeter_source = 'geometry'
  }
  if (!(P > 0)) throw new GroundError('the ground floor has no exposed perimeter; state it', `${gp}.exposed_perimeter_m`)
  const B = characteristicDimension(A, P)

  // Wall thickness w: stated, or the ground-floor outside walls' layers (area-weighted).
  let w: number, wall_thickness_source: 'stated' | 'outside walls'
  if (g.wall_thickness_m != null) { w = g.wall_thickness_m; wall_thickness_source = 'stated' } else {
    const groundZones = new Set(floors.map(({ s }) => s.zone_a))
    let aw = 0, at = 0
    for (const s of doc.surfaces) {
      if (s.kind !== 'wall' || s.zone_b !== 'outside' || !groundZones.has(s.zone_a)) continue
      const t = (library[s.construction_ref.key]?.layers ?? []).reduce((x, l) => x + (typeof l.thickness === 'number' ? l.thickness : 0), 0)
      if (t > 0) { aw += s.area_m2 * t; at += s.area_m2 }
    }
    if (!(at > 0)) throw new GroundError('required: the wall thickness at the floor\'s edge (no outside wall of a ground-floor room has layer thicknesses to read it from)', `${gp}.wall_thickness_m`)
    w = aw / at; wall_thickness_source = 'outside walls'
  }

  const ext = outdoorCycle(weather)
  const slab = g.floor_type === 'slab_on_ground'
  const susp = g.suspended ?? null
  if (!slab && !susp) throw new GroundError('required for a suspended floor: the void\'s height, wall U, ventilation openings and wind shielding', `${gp}.suspended`)
  if (!slab && g.edge_insulation) throw new GroundError('edge insulation is for a slab on ground', `${gp}.edge_insulation`)
  let v: number | null = null
  if (susp) {
    if (susp.wind_speed_m_s != null) v = susp.wind_speed_m_s
    else { let t = 0; for (let h = 0; h < weather.hours.count; h++) t += weather.hours.wind_speed[h]; v = t / weather.hours.count }
  }

  const out: GroundFloor[] = floors.map(({ s, i }) => {
    const path = `surfaces[${i}]`
    const b = library[s.construction_ref.key]
    if (!b) throw new GroundError(`construction "${s.construction_ref.key}" is not in the library given to the engine`, `${path}.construction_ref.key`)
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
    const stated = num(s.construction_ref.u_value_override) ?? num((b as { u_value_override?: unknown }).u_value_override) ?? num(b.u_value_W_per_m2K)
    // The floor as the run builds it today (stated U, finish), for its R_f.
    const own = opaqueElement({ id: s.id, area_m2: s.area_m2, tilt_deg: s.tilt_deg, boundary: 'ground', layers: b.layers ?? [], stated_u: stated, emissivity: null, path, inside_finish: finish(s.inside_finish, `${path}.inside_finish`) })
    const R_si = iso6946Films(s.tilt_deg, 'ground').R_si
    const r_f = 1 / own.u_w_per_m2k - R_si
    const d_t = equivalentThickness(w, lambda, r_f)
    const share = s.area_m2 / A
    let u: number, branch: string, H_pe: number, H_pi: number | null = null, beta: number | null = null, alpha: number | null = null
    let suspended: GroundFloor['suspended']
    const delta = penetrationDepth(lambda, soil.rho_c_j_per_m3k)
    if (slab) {
      const u0 = slabU(lambda, B, d_t)
      branch = u0.branch
      u = u0.u
      let edge: { d_prime: number; D: number } | null = null
      if (g.edge_insulation) {
        const e = edgePsi(lambda, d_t, g.edge_insulation)
        u += (2 * e.psi) / B
        edge = { d_prime: e.d_prime, D: g.edge_insulation.orientation === 'horizontal' ? g.edge_insulation.width_or_depth_m : 2 * g.edge_insulation.width_or_depth_m }
      }
      const per = slabPeriodic({ lambda, rho_c: soil.rho_c_j_per_m3k, area_m2: s.area_m2, perimeter_m: P * share, d_t, edge })
      H_pe = per.H_pe; H_pi = per.H_pi; beta = per.beta_months; alpha = per.alpha_months
    } else {
      const su = suspendedU({ lambda, b_prime: B, w_m: w, r_deck: r_f, s: susp!, v_m_s: v! })
      u = su.u; branch = 'suspended (7.2)'; H_pe = 0
      suspended = { u_f: su.u_f, u_g: su.u_g, u_x: su.u_x, d_g: su.d_g }
    }
    if (!(u > 0)) throw new GroundError(`ISO 13370 gives U ${u.toFixed(4)} W/m²K for this floor (edge insulation larger than the floor's loss?)`, path)
    const H_g = u * s.area_m2
    // Annex F: floor + 0.5 m soil (slab only) + virtual layer, so 1/U = R_si + R_f + R_soil + R_vi.
    const room = 1 / u - R_si - r_f
    let soil_m = slab ? K.soil_layer_m : 0
    if (soil_m / lambda > room) soil_m = room * lambda
    const r_vi = room - soil_m / lambda
    const outer: Layer[] = []
    if (r_vi > 1e-9) outer.push({ name: 'ISO 13370 virtual layer', kind: 'Material:NoMass', thermal_resistance: r_vi })
    if (soil_m > 1e-9) outer.push({ name: `ISO 13370 soil (${soil.label})`, thickness: soil_m, conductivity: lambda, density: soil.rho_c_j_per_m3k / 1000, specific_heat: 1000 })
    if (!outer.length) throw new GroundError('the floor alone already meets ISO 13370\'s U; nothing left for the soil', path)
    const theta = slab ? virtualTemperatures(H_g, H_pe, beta!, ext) : new Array(12).fill(ext.mean_c)
    return {
      surface_id: s.id, zone_id: doc.zones[zoneOf.get(s.id)!].id, area_m2: s.area_m2, u_layers_w_per_m2k: own.u_w_per_m2k, r_floor_m2k_per_w: r_f,
      d_t_m: d_t, branch, u_iso_w_per_m2k: u, h_g_w_per_k: H_g, h_pe_w_per_k: H_pe, h_pi_w_per_k: H_pi, beta_months: beta, alpha_months: alpha,
      delta_m: delta, soil_layer_m: soil_m, r_virtual_m2k_per_w: Math.max(0, r_vi), theta_virtual_c: theta, ...(suspended ? { suspended } : {}), outer_layers: outer,
    }
  })

  const edge = g.edge_insulation ? { ...g.edge_insulation, ...(() => { const e = edgePsi(lambda, out[0].d_t_m, g.edge_insulation!); return { d_prime_m: e.d_prime, psi_w_per_mk: e.psi } })() } : null
  const not_modelled = [
    'ISO 13370 Annex E (edge and central regions per room): every ground floor carries the building\'s U per m²',
    'the internal temperature\'s annual swing (H_pi): the room is taken at a constant temperature, so H_pi is shown, not used',
    'ground water (ISO 13370 6.6.4)',
  ]
  if (!slab) not_modelled.push('the suspended floor\'s periodic part: its virtual ground temperature is the annual mean outdoor temperature all year')
  if (out.some((f) => f.soil_layer_m < K.soil_layer_m - 1e-9 && slab)) not_modelled.push('Annex F\'s 0.5 m soil layer is thinner on a floor whose ISO 13370 U leaves less than 0.5 m of soil\'s resistance')
  return {
    method: 'iso13370', standard: 'ISO 13370:2017',
    label: `ISO 13370, B' = ${B.toFixed(1)} m, ${soil.label}${soil.key === 'stated' ? ` λ ${lambda}` : ' (Table 7)'}${slab ? '' : ', suspended floor'}`,
    floor_type: g.floor_type, area_m2: A, exposed_perimeter_m: P, perimeter_source, b_prime_m: B, soil, wall_thickness_m: w, wall_thickness_source,
    edge_insulation: edge, wind_speed_m_s: v, outdoor: { mean_c: ext.mean_c, amplitude_k: ext.amplitude_k, coldest_month: ext.coldest_month, monthly_c: ext.monthly_c.map(r4) },
    floors: out, not_modelled,
  }
}

/** Per element of the run, hourly ground temperatures for the ISO 13370 floors (null elsewhere: the run's one θ_ground). */
export function groundHours(plan: GroundResult, weather: Weather, elementIds: string[], boundaries: string[]): (Float64Array | null)[] {
  const by = new Map(plan.floors.map((f) => [f.surface_id, f]))
  const H = weather.hours.count
  return elementIds.map((id, k) => {
    const f = boundaries[k] === 'ground' ? by.get(id) : undefined
    if (!f) return null
    const a = new Float64Array(H)
    for (let h = 0; h < H; h++) a[h] = f.theta_virtual_c[weather.hours.month[h] - 1]
    return a
  })
}

/**
 * The start state of an ISO 13370 floor in the run: each node on the steady line from its outer face at θ_b (the first
 * hour's virtual temperature) to the room at θ_in (inside film R_si 0.17), rather than every node at the room's
 * temperature. The soil and virtual layer have time constants of weeks to months, longer than the warm-up, so a floor
 * started at room temperature would lose too little for its first months. Node j of the element (0 at the ground).
 */
export function groundStartProfile(e: { g_boundary: number; g: ArrayLike<number>; c: ArrayLike<number> }, tb: number, tin: number): Float64Array {
  const L = e.c.length
  const R = new Float64Array(L)
  R[0] = 1 / e.g_boundary
  for (let j = 1; j < L; j++) R[j] = R[j - 1] + 1 / e.g[j - 1]
  const tot = R[L - 1] + K.R_si_floor
  return Float64Array.from(R, (r) => tb + (tin - tb) * (r / tot))
}
