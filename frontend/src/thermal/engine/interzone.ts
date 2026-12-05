/**
 * Brief 138: air between rooms. Doors, transfer grilles and open-plan links carry air, and its heat, between two rooms;
 * a stated transfer flow carries one room's air into another.
 *
 * Two-way buoyancy flow through a vertical opening between rooms at different temperatures (Brown and Solvason 1962;
 * the large-opening formula of CIBSE AM10 (2005) and CIBSE Guide A ch. 4), the same volume each way:
 *
 *   Q = Cd · (W_eff / 3) · √(g · H³ · |ΔT| / T̄)          m³/s each way
 *
 * W_eff = W · open_fraction · s(h), s the hour's share open (its schedule, or 1 'always_on'); a grille's W is its free
 * area ÷ its height; T̄ the mean of the two rooms' absolute temperatures; g = 9.80665 m/s². Its heat into each room is
 * ρ·c_p·Q·(θ_other − θ_this), so the two rooms' lines cancel.
 *
 * A stated transfer flow q from room A to room B: room B gains ρ·c_p·q·s_t(h)·(θ_A − θ_B) (EnergyPlus's ZoneMixing
 * convention, Engineering Reference 8.4.1). Air that leaves A must come back from somewhere, so each transfer states
 * where (`balance`, PR #92 review M2), and the building's balance closes either way:
 *  - 'returns': the same flow comes back from B to A (EnergyPlus's ZoneCrossMixing): A gains ρ·c_p·q·(θ_B − θ_A), the
 *    two rooms' lines cancel.
 *  - 'receiver_extract': B's extract fans (MEV) draw it. Refused unless B's extract, Σ flow × share running, is at
 *    least the transfers it draws every hour. Of B's extract, q now comes from A instead of outdoors, and A takes q of
 *    outdoor make-up air: A's conductance to outdoor air rises by ρc·q, B's falls by ρc·q, each its own line
 *    ('transfer_make_up'). The transfer itself carries the same ρc as the fans and the make-up air
 *    (ENGINE_CONSTANTS.rho_c_air, scaled as the ventilation is when the run takes outdoor air's heat capacity), so
 *    A's + B's make-up lines + B's transfer line = ρc·q·[(θ_e − θ_A) − (θ_e − θ_B) + (θ_A − θ_B)] = 0 exactly. Not with weather-driven air yet (refused): there the
 *    fans are in the room's pressure balance, not a conductance.
 * Buoyancy and a transfer through one opening are added (stated, as EnergyPlus adds its mixing objects).
 *
 * ρ·c_p is moist air's at the two rooms' mean temperature, the hour's barometric pressure and outdoor humidity ratio
 * (EnergyPlus takes the mixing air's at the two zones' mean conditions; airflow.ts rhoAir, cpAir; no moisture is added in
 * a room, so its humidity is outdoor's).
 *
 * In the run (network.ts `interzone_air`) each step's conductance g = ρ·c_p·Q comes from the rooms' air temperatures at
 * the step before (Q follows √ΔT); the heat g·(θ_from − θ_to) is taken at this step's temperatures inside the zone-air
 * system, as ventilation's, so a large opening cannot overshoot at a 15-minute step.
 *
 * Openings between floors (a stair) are refused for the buoyancy kinds: the formula is for an opening in a vertical
 * partition between rooms on one level.
 */
import type { ModelDocument } from '../schema/model'
import { airWeather, cpAir, rhoAir } from './airflow'
import { ScheduleError, scheduleFractions } from './pumps'
import type { Weather } from './types'
import { ENGINE_CONSTANTS as K } from './constants'
import type { ZoneVentilation } from './ventilation'

export class InterzoneError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`); this.name = 'InterzoneError' }
}

/** Standard gravity, m/s². */
export const G_STD = 9.80665
export const ALWAYS_ON = 'always_on'

/** The labels the results carry with the numbers (brief requirement 3: every result states its method). */
export const INTERZONE_METHOD = {
  buoyancy: 'Two-way buoyancy flow through the opening, Q = Cd·(W/3)·√(g·H³·ΔT/T̄) each way (Brown and Solvason 1962; CIBSE AM10, CIBSE Guide A ch. 4)',
  transfer: 'Stated transfer flow: the receiving room gains ρ·c_p·q·(θ_from − θ_to) (EnergyPlus ZoneMixing convention); it either returns the other way (ZoneCrossMixing) or is drawn by the receiving room\'s extract fans',
  make_up: 'Make-up air for a transfer drawn by an extract fan: the source room takes outdoor air ρc·q, the receiving room\'s extract takes q less from outdoors (the building\'s balance closes)',
  air: 'ρ·c_p of moist air at the two rooms\' mean temperature, the hour\'s pressure and outdoor humidity (EnergyPlus mixing convention); a transfer drawn by an extract fan takes the fans\' ρ·c_p, so its make-up air balances it',
} as const

/**
 * Two-way buoyancy volume flow each way, m³/s (Brown and Solvason; CIBSE AM10). `w_eff` the opening's effective width
 * (width × how far open × share of the hour open), `h` its height, `dT` the rooms' difference, `tMeanK` their mean, K.
 */
export function buoyancyFlow(cd: number, w_eff: number, h: number, dT: number, tMeanK: number): number {
  if (!(w_eff > 0) || !(h > 0) || dT === 0) return 0
  return cd * (w_eff / 3) * Math.sqrt((G_STD * h * h * h * Math.abs(dT)) / tMeanK)
}

/** ρ·c_p of the air carried between two rooms, J/m³K (EnergyPlus's mixing convention, see the header). */
export function mixingRhoCp(thetaA: number, thetaB: number, pressure: number, w: number): number {
  const t = 0.5 * (thetaA + thetaB)
  return rhoAir(pressure, t, w) * cpAir(w)
}

export type TransferBalance = 'returns' | 'receiver_extract'
export type OpeningKind = 'door' | 'grille' | 'open_link' | 'transfer'

export interface InterzoneOpeningRun {
  id: string
  kind: OpeningKind
  zone_a: number
  zone_b: number
  /** The buoyancy part: Cd · W_eff(h)/3 · √(g·H³) without the share, per hour (0 none), and H. Null for 'transfer'. */
  buoyancy: { k_per_hour: Float64Array; height_m: number } | null
  /** The transfer part: from, to, m³/s each hour, and where the air goes back to (review M2). Null when none. */
  transfer: { from: number; to: number; q_m3s: Float64Array; balance: TransferBalance } | null
}

export interface InterzoneAir {
  openings: InterzoneOpeningRun[]
  /** Directed links for the network, and the opening each belongs to. */
  links: { from: number; to: number; opening: number; as_ventilation?: boolean }[]
  /** Review M2: each 'receiver_extract' transfer's outdoor make-up air, a signed conductance to outdoor air per zone,
   *  W/K each hour (+ρc·q the source, −ρc·q the receiver); added to the zones' ventilation conductance. */
  make_up: { opening: number; zone: number; w_per_k: Float64Array }[]
  /** network.ts interzone_air.at: each link's conductance this step. */
  at: (h: number, frac: number, theta: ArrayLike<number>, g: Float64Array, record_w: number) => void
  /** Per opening: mean volume flow each way (buoyancy) plus transfer, m³/h over the year, and hours with any flow. */
  report: () => { id: string; mean_flow_m3_per_h: number; hours_open: number }[]
}

const pos = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0

/**
 * The document's openings between rooms, read and checked (refusals by path), ready for the run; null when none.
 * `vent`: the run's ventilation entries per zone (null when the run takes none) and whether the document's air is
 * weather-driven, for the 'receiver_extract' check (review M2).
 */
export function buildInterzoneAir(doc: ModelDocument, weather: Weather, vent: { mech: ZoneVentilation[][] | null; weather_driven: boolean }): InterzoneAir | null {
  const list = doc.interzone_air ?? []
  if (!list.length) return null
  const hours = weather.hours
  const H = hours.count
  const zi = new Map(doc.zones.map((z, i) => [z.id, i]))
  const share = (ref: unknown, path: string): Float64Array => {
    if (ref == null) throw new InterzoneError(`required: the share of each hour it is open ('${ALWAYS_ON}' or a schedule profile)`, path)
    if (ref === ALWAYS_ON) return new Float64Array(H).fill(1)
    try { return scheduleFractions(doc, String(ref), hours, path) } catch (e) {
      if (e instanceof ScheduleError) throw new InterzoneError(e.message.slice(e.path.length + 2), e.path)
      throw e
    }
  }
  const ids = new Set<string>()
  const openings: InterzoneOpeningRun[] = list.map((o, i) => {
    const p = `interzone_air[${i}]`
    if (ids.has(o.id)) throw new InterzoneError(`id "${o.id}" is used twice`, `${p}.id`)
    ids.add(o.id)
    const a = zi.get(o.zone_a), b = zi.get(o.zone_b)
    if (a == null) throw new InterzoneError(`zone "${o.zone_a}" does not exist`, `${p}.zone_a`)
    if (b == null) throw new InterzoneError(`zone "${o.zone_b}" does not exist`, `${p}.zone_b`)
    if (a === b) throw new InterzoneError('an opening joins two different rooms', `${p}.zone_b`)
    let buoyancy: InterzoneOpeningRun['buoyancy'] = null
    if (o.kind !== 'transfer') {
      if (doc.zones[a].floor !== doc.zones[b].floor) throw new InterzoneError('the buoyancy formula is for an opening between rooms on one floor; openings between floors are not modelled', `${p}.zone_b`)
      if (!pos(o.cd) || o.cd! > 1) throw new InterzoneError('required: the discharge coefficient (above 0, at most 1)', `${p}.cd`)
      if (!pos(o.height_m)) throw new InterzoneError('required: the opening\'s height, m', `${p}.height_m`)
      let width: number
      if (o.kind === 'grille') {
        if (!pos(o.free_area_m2)) throw new InterzoneError('required: the grille\'s free area, m²', `${p}.free_area_m2`)
        if (o.width_m != null) throw new InterzoneError('a grille states its free area, not a width', `${p}.width_m`)
        width = o.free_area_m2! / o.height_m!
      } else {
        if (!pos(o.width_m)) throw new InterzoneError('required: the opening\'s clear width, m', `${p}.width_m`)
        if (o.free_area_m2 != null) throw new InterzoneError(`a ${o.kind === 'door' ? 'door' : 'open link'} states its width and height, not a free area`, `${p}.free_area_m2`)
        width = o.width_m!
      }
      const f = o.open_fraction
      if (f == null || !(f >= 0 && f <= 1)) throw new InterzoneError('required: how far it is open when open, 0 to 1', `${p}.open_fraction`)
      const s = share(o.hours_ref, `${p}.hours_ref`)
      const k = new Float64Array(H)
      const k0 = o.cd! * (width * f) / 3 * Math.sqrt(G_STD * o.height_m! ** 3)
      for (let h = 0; h < H; h++) k[h] = k0 * s[h]
      buoyancy = { k_per_hour: k, height_m: o.height_m! }
    } else {
      for (const key of ['cd', 'width_m', 'height_m', 'free_area_m2', 'open_fraction', 'hours_ref'] as const) {
        if (o[key] != null) throw new InterzoneError('a transfer states only its flow', `${p}.${key}`)
      }
      if (!o.transfer) throw new InterzoneError('required: the stated flow (from_zone, flow_ls, hours_ref)', `${p}.transfer`)
    }
    let transfer: InterzoneOpeningRun['transfer'] = null
    if (o.transfer) {
      const t = o.transfer, tp = `${p}.transfer`
      const from = zi.get(t.from_zone)
      if (from == null || (from !== a && from !== b)) throw new InterzoneError(`must be one of the opening's two rooms ("${o.zone_a}" or "${o.zone_b}")`, `${tp}.from_zone`)
      if (!(typeof t.flow_ls === 'number' && Number.isFinite(t.flow_ls) && t.flow_ls >= 0)) throw new InterzoneError('required: l/s, 0 or more', `${tp}.flow_ls`)
      const s = share(t.hours_ref, `${tp}.hours_ref`)
      const bal = t.balance
      if (bal !== 'returns' && bal !== 'receiver_extract') throw new InterzoneError("required: where the air goes back to: 'returns' (the same flow comes back the other way) or 'receiver_extract' (the receiving room's extract fans draw it)", `${tp}.balance`)
      if (bal === 'receiver_extract') {
        if (vent.weather_driven) throw new InterzoneError("a transfer drawn by an extract fan is not modelled with weather-driven air yet (the fan is in the room's pressure balance); state 'returns'", `${tp}.balance`)
        if (!vent.mech) throw new InterzoneError("a transfer drawn by an extract fan needs the run's ventilation entries (options.ventilation 'document')", `${tp}.balance`)
      }
      const q = Float64Array.from(s, (x) => (x * t.flow_ls) / 1000)
      transfer = { from, to: from === a ? b : a, q_m3s: q, balance: bal }
    }
    return { id: o.id, kind: o.kind, zone_a: a, zone_b: b, buoyancy, transfer }
  })

  // Review M2: the receiving room's extract must draw at least the transfers it is said to draw, every hour.
  const drawn = new Map<number, Float64Array>()
  const make_up: InterzoneAir['make_up'] = []
  openings.forEach((o, i) => {
    const t = o.transfer
    if (!t || t.balance !== 'receiver_extract') return
    const d = drawn.get(t.to) ?? new Float64Array(H)
    drawn.set(t.to, d)
    const mev = vent.mech![t.to].filter((v) => v.kind === 'mev')
    for (let h = 0; h < H; h++) {
      d[h] += t.q_m3s[h]
      let ex = 0
      for (const v of mev) ex += v.flow_m3s * v.running[h]
      if (d[h] > ex + 1e-9) throw new InterzoneError(`room "${doc.zones[t.to].id}" must have extract fans (MEV) drawing at least the transfers into it: hour ${h} they draw ${(ex * 1000).toFixed(1)} l/s, the transfers ${(d[h] * 1000).toFixed(1)} l/s`, `interzone_air[${i}].transfer.balance`)
    }
    make_up.push({ opening: i, zone: t.from, w_per_k: Float64Array.from(t.q_m3s, (q) => K.rho_c_air * q) })
    make_up.push({ opening: i, zone: t.to, w_per_k: Float64Array.from(t.q_m3s, (q) => -K.rho_c_air * q) })
  })

  // Links: a buoyancy opening is a pair (a→b, b→a) with one conductance; a transfer one link, or a pair when it returns.
  const links: InterzoneAir['links'] = []
  const pairOf = new Int32Array(openings.length).fill(-1), transOf = new Int32Array(openings.length).fill(-1)
  openings.forEach((o, i) => {
    if (o.buoyancy) { pairOf[i] = links.length; links.push({ from: o.zone_a, to: o.zone_b, opening: i }, { from: o.zone_b, to: o.zone_a, opening: i }) }
    if (o.transfer) {
      transOf[i] = links.length
      links.push({ from: o.transfer.from, to: o.transfer.to, opening: i, ...(o.transfer.balance === 'receiver_extract' ? { as_ventilation: true } : {}) })
      if (o.transfer.balance === 'returns') links.push({ from: o.transfer.to, to: o.transfer.from, opening: i })
    }
  })
  const wx = airWeather(hours, weather.header.elevation)
  const flowSum = new Float64Array(openings.length), openH = new Float64Array(openings.length)
  const at = (h: number, _frac: number, theta: ArrayLike<number>, g: Float64Array, w: number) => {
    const p = wx.p_hour[h], hw = wx.w[h]
    for (let i = 0; i < openings.length; i++) {
      const o = openings[i]
      const ta = theta[o.zone_a], tb = theta[o.zone_b]
      const rc = mixingRhoCp(ta, tb, p, hw)
      let q = 0
      if (o.buoyancy) {
        const k = o.buoyancy.k_per_hour[h]
        const dT = Math.abs(ta - tb)
        q = k > 0 && dT > 0 ? k * Math.sqrt(dT / (0.5 * (ta + tb) + 273.15)) : 0
        g[pairOf[i]] = rc * q; g[pairOf[i] + 1] = rc * q
      }
      let qt = 0
      if (o.transfer) {
        qt = o.transfer.q_m3s[h]
        // Review M2: drawn by a fan, its ρ·c_p is the fans' (and the make-up air's), so the building's balance closes.
        g[transOf[i]] = (o.transfer.balance === 'receiver_extract' ? K.rho_c_air : rc) * qt
        if (o.transfer.balance === 'returns') g[transOf[i] + 1] = rc * qt
      }
      if (w > 0) { flowSum[i] += w * (q + qt) * 3600; if (q + qt > 0) openH[i] += w }
    }
  }
  const report = () => openings.map((o, i) => ({ id: o.id, mean_flow_m3_per_h: flowSum[i] / H, hours_open: openH[i] }))
  return { openings, links, make_up, at, report }
}
