/**
 * Brief 132: hot water store standing loss and pipework losses (hot water secondary circulation, wet heating), and the
 * heat they give the rooms they sit in. The one calculation (Rule 11): the run takes each loss in a room as a
 * conductance to a held temperature (network.ts `source`), the results report each loss from the room's own air
 * temperature (model.ts `results.distribution`), and Systems reads that to make the plant supply it (systems.ts).
 *
 * Methods, each labelled on its result:
 *   store, declared     BS EN 12897:2016 declared standing heat loss Q (kWh in 24 h, the ErP label's figure under
 *                       Regulation (EU) 812/2013), measured with the store at 65 °C in 20 °C air:
 *                       UA = Q × 1000 / 24 / 45 W/K.
 *   store, UA           the store's heat loss coefficient, stated.
 *   store, insulation   a flat layer and one surface resistance: UA = A / (t/λ + R_s), R_s = 0.13 m²K/W (BS EN ISO
 *                       6946:2017 Table 7, inside surface, horizontal heat flow).
 *   pipe, stated        the linear heat loss coefficient U', W/(m·K), stated.
 *   pipe, insulation    BS EN ISO 12241 (the method BS 5422 tabulates with): per metre,
 *                         q = (T_w − T_s) / R_ins = (T_s − T_a)·π·D_o·h_se,   R_ins = ln(D_o/D_i) / (2πλ),
 *                         h_se = h_r + h_cv,  h_r = ε·σ·(T_s⁴ − T_a⁴)/(T_s − T_a),  h_cv = 1.25·(ΔT_s / D_o)^¼
 *                       (horizontal pipe, laminar free convection), solved for T_s; the pipe wall's own resistance is
 *                       left out (metal). U' = q / (T_w − T_a), rated once at the water temperature in 20 °C still air.
 *
 * Each hour a loss's conductance is UA, or U'·L × the hour's on-fraction (its schedule and season); the loss is that
 * × (T_water − T_ambient), with T_ambient the room's air (zone), a stated temperature (fixed) or the outdoor air.
 * Hot water stores sit at `services.dhw.storage_setpoint_c`. Nothing is filled in: a missing input is refused by path.
 */
import type { LossLocation, ModelDocument, PipeRun, StoreLoss } from '../schema/model'
import { ENGINE_CONSTANTS as K } from './constants'
import { ScheduleError, scheduleFractions } from './pumps'
import type { Weather } from './types'

export class DistributionError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`); this.name = 'DistributionError' }
}

/** BS EN 12897:2016: the declared standing loss is measured with the store at 65 °C in 20 °C air. */
export const BS_EN_12897_TEST_DELTA_K = 45
/** BS EN ISO 6946:2017 Table 7: inside surface resistance, horizontal heat flow, m²K/W. */
export const ISO_6946_RS = 0.13
/** The still air a pipe's insulation is rated in (U' is fixed for the run), °C. */
export const PIPE_RATING_AMBIENT_C = 20

export type LossEndUse = 'dhw_storage_loss' | 'dhw_distribution_loss' | 'heating_distribution_loss'

export interface LossEntry {
  group_index: number
  group_id: string
  kind: 'store' | 'pipe'
  /** The store's system id, or the pipe run's own id. */
  id: string
  label: string | null
  end_use: LossEndUse
  location: LossLocation
  /** The zone it is in (location 'zone'), else null. */
  zone_index: number | null
  /** The water's temperature, °C. */
  water_c: number
  /** UA (store) or U'·L (pipe), W/K, when hot. */
  coefficient_w_per_k: number
  /** Pipe only: U', W/(m·K), and the length, m. */
  w_per_m_k: number | null
  length_m: number | null
  /** The conductance each hour, W/K (the coefficient × the hour's on-fraction). */
  g_w_per_k: Float64Array
  hours_hot: number
  /** The method and its source, in words (shown with the result). */
  method: string
  default_from: string | null
}

/** A store's UA, W/K, and its method label. */
export function storeUa(loss: StoreLoss['loss']): { ua_w_per_k: number; method: string } {
  if ('declared_kwh_per_24h' in loss) {
    return { ua_w_per_k: (loss.declared_kwh_per_24h * 1000) / 24 / BS_EN_12897_TEST_DELTA_K, method: `declared standing loss ${loss.declared_kwh_per_24h} kWh/24h (BS EN 12897:2016, measured at 65 °C in 20 °C air)` }
  }
  if ('ua_w_per_k' in loss) return { ua_w_per_k: loss.ua_w_per_k, method: `heat loss coefficient ${loss.ua_w_per_k} W/K, stated` }
  const u = 1 / (loss.insulation_mm / 1000 / loss.conductivity_w_mk + ISO_6946_RS)
  return { ua_w_per_k: u * loss.area_m2, method: `${loss.insulation_mm} mm insulation at λ ${loss.conductivity_w_mk} W/mK over ${loss.area_m2} m², flat layer with R_s 0.13 m²K/W (BS EN ISO 6946)` }
}

/**
 * BS EN ISO 12241: an insulated horizontal pipe's heat loss per metre, W/m, at water `water_c` in still air `air_c`,
 * and its outer surface temperature. The surface temperature is found by bisection on the balance between conduction
 * through the insulation and the surface film.
 */
export function pipeLossPerMetre(od_mm: number, insulation_mm: number, conductivity_w_mk: number, emissivity: number, water_c: number, air_c: number): { w_per_m: number; surface_c: number } {
  const Di = od_mm / 1000, Do = (od_mm + 2 * insulation_mm) / 1000
  const rIns = insulation_mm > 0 ? Math.log(Do / Di) / (2 * Math.PI * conductivity_w_mk) : 0
  const Ta = air_c + 273.15
  const film = (ts: number) => {
    const dT = ts - air_c
    if (!(Math.abs(dT) > 1e-12)) return 0
    const Ts = ts + 273.15
    const hr = (emissivity * K.sigma * (Ts ** 4 - Ta ** 4)) / dT
    const hcv = 1.25 * Math.pow(Math.abs(dT) / Do, 0.25)
    return (hr + hcv) * Math.PI * Do * dT
  }
  if (water_c === air_c) return { w_per_m: 0, surface_c: air_c }
  // f(ts) = conduction − film: decreasing in ts between the air and the water temperatures.
  let lo = Math.min(air_c, water_c), hi = Math.max(air_c, water_c)
  const f = (ts: number) => (rIns > 0 ? (water_c - ts) / rIns : (water_c - ts) * 1e9) - film(ts)
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi)
    const v = f(mid)
    if ((v > 0) === (water_c > air_c)) lo = mid; else hi = mid
  }
  const ts = 0.5 * (lo + hi)
  return { w_per_m: film(ts), surface_c: ts }
}

/** A pipe run's U', W/(m·K), and its method label. */
export function pipeU(run: Pick<PipeRun, 'loss' | 'water_c'>): { w_per_m_k: number; method: string } {
  const l = run.loss
  if ('w_per_m_k' in l) return { w_per_m_k: l.w_per_m_k, method: `linear heat loss ${l.w_per_m_k} W/(m·K), stated` }
  const dT = run.water_c - PIPE_RATING_AMBIENT_C
  const q = pipeLossPerMetre(l.outside_diameter_mm, l.insulation_mm, l.conductivity_w_mk, l.emissivity, run.water_c, PIPE_RATING_AMBIENT_C)
  const u = dT !== 0 ? q.w_per_m / dT : 0
  return { w_per_m_k: u, method: `${l.outside_diameter_mm} mm pipe, ${l.insulation_mm} mm insulation at λ ${l.conductivity_w_mk} W/mK, surface ε ${l.emissivity}: ${u.toFixed(3)} W/(m·K) by BS EN ISO 12241 (as BS 5422), rated at ${run.water_c} °C in ${PIPE_RATING_AMBIENT_C} °C still air` }
}

/** Every stated store and pipe run on the document's enabled systems, with its hourly conductance. */
export function distributionEntries(doc: ModelDocument, hours: Weather['hours']): LossEntry[] {
  const H = hours.count
  const zIdx = new Map(doc.zones.map((z, i) => [z.id, i]))
  const out: LossEntry[] = []
  const zoneOf = (loc: LossLocation, path: string) => {
    if (loc.kind !== 'zone') return null
    const zi = zIdx.get(loc.zone_id)
    if (zi == null) throw new DistributionError(`zone "${loc.zone_id}" does not exist`, `${path}.location.zone_id`)
    return zi
  }
  doc.system_groups.forEach((g, gi) => {
    if (!g.enabled) return
    const gp = `system_groups[${gi}]`
    if (g.store_loss != null) {
      const p = `${gp}.store_loss`
      if (g.service !== 'dhw') throw new DistributionError(`a ${g.service} system has no hot water store`, p)
      const store = doc.services.dhw.storage_setpoint_c
      if (store == null) throw new DistributionError('required: the store temperature, for its standing loss', 'services.dhw.storage_setpoint_c')
      const { ua_w_per_k, method } = storeUa(g.store_loss.loss)
      out.push({
        group_index: gi, group_id: g.id, kind: 'store', id: g.id, label: g.label ?? null, end_use: 'dhw_storage_loss', location: g.store_loss.location,
        zone_index: zoneOf(g.store_loss.location, p), water_c: store, coefficient_w_per_k: ua_w_per_k, w_per_m_k: null, length_m: null,
        g_w_per_k: new Float64Array(H).fill(ua_w_per_k), hours_hot: H, method: `Hot water store: ${method}; store at ${store} °C all year`, default_from: g.store_loss.default_from,
      })
    }
    ;(g.pipework ?? []).forEach((r, j) => {
      const p = `${gp}.pipework[${j}]`
      if (g.service !== 'heating' && g.service !== 'dhw') throw new DistributionError(`a ${g.service} system has no water pipework`, p)
      const zi = zoneOf(r.location, p)
      let length: number
      if ('m' in r.length) length = r.length.m
      else {
        if (zi == null) throw new DistributionError('a length per m² of floor needs the run to be in a zone', `${p}.length`)
        length = r.length.m_per_m2 * doc.zones[zi].area_m2
      }
      const { w_per_m_k, method } = pipeU(r)
      let sched: Float64Array | null = null
      if (r.runs === 'schedule') {
        if (r.schedule_ref == null) throw new DistributionError('required: the schedule the pipework is hot to', `${p}.schedule_ref`)
        try { sched = scheduleFractions(doc, r.schedule_ref, hours, `${p}.schedule_ref`) } catch (e) {
          if (e instanceof ScheduleError) throw new DistributionError(e.message.slice(e.path.length + 2), e.path)
          throw e
        }
      }
      // Review M2: a heating system's pumps run in its season (Brief 114: the months stated, else the months with
      // load); its pipework follows the same season, but only as stated. The months with load are not known before
      // the run, and the pipe heat itself changes them, so a heating run hot continuously must state its months.
      if (g.service === 'heating' && r.runs === 'continuous' && r.season_months == null) {
        throw new DistributionError('required: the months of the heating season the pipework is hot (it follows its system\'s season, as the pumps do; the months with load are not known before the run)', `${p}.season_months`)
      }
      const season = r.season_months ? new Set(r.season_months) : null
      const coef = w_per_m_k * length
      const gw = new Float64Array(H)
      let hrs = 0
      for (let h = 0; h < H; h++) {
        const on = (season && !season.has(hours.month[h]) ? 0 : 1) * (sched ? sched[h] : 1)
        gw[h] = coef * on
        hrs += on
      }
      const when = `${r.runs === 'schedule' ? `hot to schedule "${r.schedule_ref}"` : 'hot continuously'}${season ? ` in months ${[...season].sort((a, b) => a - b).join(', ')}` : ' all year'}`
      out.push({
        group_index: gi, group_id: g.id, kind: 'pipe', id: r.id, label: r.label ?? null,
        end_use: g.service === 'dhw' ? 'dhw_distribution_loss' : 'heating_distribution_loss', location: r.location, zone_index: zi,
        water_c: r.water_c, coefficient_w_per_k: coef, w_per_m_k, length_m: length, g_w_per_k: gw, hours_hot: hrs,
        method: `${g.service === 'dhw' ? 'Hot water circulation' : 'Heating pipework'}: ${+length.toFixed(2)} m, ${method}; water ${r.water_c} °C, ${when}`, default_from: r.default_from,
      })
    })
  })
  return out
}

/** Each zone's held-temperature source for the run (network.ts `source`): ΣG and the G-weighted temperature; null without one. */
export function zoneSources(entries: readonly LossEntry[], zones: number, H: number): ({ w_per_k: Float64Array; c: Float64Array } | null)[] {
  const out: ({ w_per_k: Float64Array; c: Float64Array } | null)[] = Array.from({ length: zones }, () => null)
  for (const e of entries) {
    if (e.zone_index == null) continue
    let s = out[e.zone_index]
    if (!s) { s = { w_per_k: new Float64Array(H), c: new Float64Array(H) }; out[e.zone_index] = s }
    for (let h = 0; h < H; h++) { s.w_per_k[h] += e.g_w_per_k[h]; s.c[h] += e.g_w_per_k[h] * e.water_c }
  }
  for (const s of out) if (s) for (let h = 0; h < H; h++) s.c[h] = s.w_per_k[h] > 0 ? s.c[h] / s.w_per_k[h] : 0
  return out
}

/** A loss's heat each hour, W: G × (T_water − T_ambient), with the ambient each hour (the room's air, a fixed or outdoor temperature). */
export function lossHeat(e: LossEntry, ambient: ArrayLike<number>): Float64Array {
  const H = e.g_w_per_k.length
  const w = new Float64Array(H)
  for (let h = 0; h < H; h++) w[h] = e.g_w_per_k[h] * (e.water_c - ambient[h])
  return w
}
