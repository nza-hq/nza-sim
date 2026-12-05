/**
 * Brief 107 Part 1: systems by zone group. The energy each installed system draws to serve the zones' demand.
 *
 * Inputs: the document, its model results (each zone's hourly heating and cooling, Engines 1 and 2), and the weather's
 * hours. The gains' electricity and the ventilation's running hours come from `gains.ts` and `ventilation.ts`, the
 * same functions the demand run uses, so nothing is calculated a second way.
 *
 * Per end use, as today's systems path (`systemsEngine.js` computeSystemsDelivered; docs/audit/107/00_reconnaissance.md):
 *   heating, cooling   each zone's demand × the share of each enabled group serving it ÷ the group's efficiency
 *   hot water          the tap-mix model (CLAUDE.md Systems scope), per zone from its occupants or floor, × share ÷ η
 *   hot water pump     services.dhw.circulation_pump_w, all year, when any hot water system is installed
 *   fans               each running mechanical ventilation entry's SFP × flow × the hours it runs (Brief 114: as its
 *                      `runs` says: continuous, a schedule, or on demand following the people). Brief 134: fans.ts,
 *                      the SFP stated or from the fan's pressure and efficiency, and a part-load curve on demand
 *   pumps              Brief 114: each heating, cooling and hot water system's pumps (pumps.ts), from the heat it gave
 *                      each hour; fixed or variable speed; continuous in its season, with demand, or to a schedule
 *   other loads        Brief 114: lifts, external lighting (continuous, a schedule, or dusk to dawn), as 'auxiliary'
 *   lighting, small power, auxiliary   the gains' electricity (before the gain fraction), split between the groups
 *                      that serve the zone by share × control factor (normalised, as today; the total is the
 *                      electricity whatever the factor). With no group, the electricity still counts, under no group.
 *
 * Nothing is filled in. Today's fallbacks (60/10/40 °C, 80 L, 21/24 °C, an unknown source counted as electricity, an
 * efficiency of 0 giving 0) are refusals here, each named by its path. A zone with demand that no group serves, or
 * whose groups' shares do not total 100 %, is refused. Proportional split only (no capacity, lead/lag or hand-off).
 *
 * Brief 132: a hot water store's standing loss and a heating or hot water system's pipework losses, as the run worked
 * them out (results.distribution, engine/distribution.ts), are made by their system: their heat ÷ its efficiency, in
 * the system's fuel, as their own end-use lines ('dhw_storage_loss', 'dhw_distribution_loss',
 * 'heating_distribution_loss'; Rule 9). A water heater with an output keeps its store and pipes hot first.
 *
 * Brief 130: a heating or cooling system that states `performance` (a heat pump's or chiller's curve) draws, each
 * hour, the heat it gave ÷ that hour's COP (EER) with BS EN 14825 part load (plantCurves.ts), in place of its fixed
 * efficiency; its `curves` result carries the hourly COP and the seasonal figure. Without it, nothing changes.
 *
 * Out of scope: carbon, renewables, dead legs and primary pipework (design note Rev A).
 */
import type { ModelDocument } from '../schema/model'
import { zoneGains, GainsError, type GainKind } from './gains'
import { readBuildingCoolingKwh, readBuildingHeatingKwh, readBuildingHumidificationKwh, readBuildingLatentCoolingKwh, readDistribution, readZoneMoisture, type ModelResults } from './results'
import type { Weather } from './types'
import { VentilationError, zoneVentilation } from './ventilation'
import { hotWaterUse, waterHeater, zoneHotWater } from './hotWater'
import { lightingControlKwh } from './daylight'
import { isDark, runPumps, scheduleFractions, ScheduleError } from './pumps'
import { runFans, type FanResult } from './fans'
import { curveFuel, resolveCurve, type ResolvedCurve } from './plantCurves'

export const FUELS = ['electricity', 'gas', 'oil', 'biomass', 'district_heating', 'district_cooling'] as const
export type Fuel = (typeof FUELS)[number]

/** A system's `source` to the fuel it draws (today's _sourceToFuel; heat pumps draw electricity). Unknown is refused. */
const SOURCE_FUEL: Record<string, Fuel> = {
  electricity: 'electricity', ambient_air: 'electricity', ambient_ground: 'electricity', gas: 'gas', oil: 'oil',
  biomass: 'biomass', district_heating: 'district_heating', district_cooling: 'district_cooling',
}

export const END_USES = ['heating', 'cooling', 'cooling_latent', 'humidification', 'dhw', 'dhw_circulation', 'pumps', 'fans', 'lighting', 'small_power', 'auxiliary', 'dhw_storage_loss', 'dhw_distribution_loss', 'heating_distribution_loss'] as const
export type EndUse = (typeof END_USES)[number]

/** Water's heat capacity, kWh per litre per kelvin (today's WATER_SHC_KWH_PER_L_PER_K). */
export { WATER_KWH_PER_L_K } from './hotWater'
/** Today's tolerance on a service's shares totalling 100 % (systemsEngine.js _validateShares). */
const SHARE_TOLERANCE_PCT = 0.5

export interface SystemsMissing { path: string; message: string }

export interface GroupResult {
  id: string
  service: EndUse
  label: string | null
  fuel: Fuel
  efficiency: number | null
  /** Heat (or for thin entries, electricity) the group serves over the year, kWh. */
  served_kwh: number
  /** Energy the group draws over the year, kWh of its fuel (what a meter reads). */
  fuel_kwh: number
  /** Hourly energy drawn, W per hour. */
  fuel_w: Float64Array
  /**
   * Brief 135: the latent heat it serves over the year, kWh: dehumidification for a cooling system, humidification for a
   * heating system (moisture.ts). Its own line, not in served_kwh; its fuel is in fuel_kwh at the same efficiency. Absent: none.
   */
  latent_kwh?: number
  /**
   * Brief 135 (review M6, Rule 9): the part of fuel_kwh / fuel_w drawn for that latent heat. It goes to its own end-use
   * line ('cooling_latent' for a cooling system, 'humidification' for a heating system), never to 'cooling' / 'heating'.
   */
  latent_fuel_kwh?: number
  latent_fuel_w?: Float64Array
}

/** One line per end use and fuel: the building's energy use (Rule 9: these lines sum to the totals by fuel). */
export interface EndUseLine { end_use: EndUse; fuel: Fuel; kwh: number }

export interface SystemsResults {
  groups: GroupResult[]
  /** Energy not drawn through a group (fans, the hot water pump, and thin electricity no group names), by end use. */
  ungrouped: { end_use: EndUse; zone_id: string | null; entry_id: string | null; kwh: number; w: Float64Array }[]
  end_uses: EndUseLine[]
  /** Building energy use by fuel, kWh a year. */
  by_fuel: Record<Fuel, number>
  floor_m2: number
  /** Hourly electricity, W per hour: every end use's electricity summed. */
  electricity_w: Float64Array
  /** Hot water: tap-mix inputs as used, and the demand served (kWh a year, at the store). */
  dhw: { hot_fraction: number; demand_kwh: number } | null
  /**
   * Brief 120: each hot water system with its water heater's output stated, in the document's order: its share of the
   * taps' draw against the heater and its store (hotWater.ts `waterHeater`). Empty: none states one.
   */
  water_heaters: WaterHeaterResult[]
  /** Each served zone's demand by service, kWh a year. */
  zone_demand: { zone_id: string; service: 'heating' | 'cooling' | 'dhw' | 'cooling_latent' | 'humidification'; kwh: number }[]
  /** Inputs the document states that this engine does not use yet (review F4): shown, never silently dropped. */
  not_modelled: { path: string; what: string }[]
  /** Brief 114: each system's pumps, in the document's order; their energy is the 'pumps' lines (ungrouped, by system id). */
  pumps: PumpResult[]
  /** Brief 114: the building's other loads (lifts, external lighting); their energy is 'auxiliary' lines by load id. */
  other_loads: OtherLoadResult[]
  /**
   * Brief 137: each lit zone's lighting profile whose lighting system dims to daylight or senses occupancy, with its
   * method label and kWh without the controls, taken off by each, and left (the left is inside the 'lighting' line).
   */
  lighting_controls: LightingControlResult[]
  /** Brief 132: each hot water store and pipe run, made by its system; their energy is their end-use lines. */
  losses: LossResult[]
  /** Brief 134: each running mechanical ventilation entry's fans (method, SFP, curve); their energy is the 'fans' lines by entry id. */
  fans: FanResult[]
  /** Brief 130: each heating or cooling system with a performance curve, in the document's order. Empty: none states one. */
  curves: CurveResult[]
}

/**
 * Brief 130: a heat pump's or chiller's curve over the year. Its heat and electricity are its group's served_kwh and
 * fuel_kwh (one exposure, Rule 11); the hours it was capacity-limited are its plant's `hours_short` (ModelResults.plants).
 */
export interface CurveResult {
  id: string
  kind: 'heat_pump' | 'chiller'
  /** The method and its source, in words: shown beside every number below (Rule 10). */
  method: string
  assumes: string[]
  /** The COP (EER) achieved each hour, part load included; NaN in an hour with no output. */
  cop_h: Float64Array
  /** The stated efficiency_metric (SCOP / SEER), not used when the curve is: shown beside the curve's seasonal figure. */
  stated_metric: number | null
  hours_running: number
  /** Hours below the minimum modulation ratio (cycling, BS EN 14825 Cd). */
  hours_cycling: number
  /** Hours whose source or flow temperature was outside the table (held at its edge), or ΔT below the library's 15 K. */
  hours_outside_table: number
  /** Hours with output above the hour's capacity: only in a run without capacity limits (emitter_limit 'none'). */
  hours_above_capacity: number
  /** The hour-by-hour output's lowest and highest, W. */
  cap_min_w: number
  cap_max_w: number
  /** The lowest and highest full-output COP (EER) over the hours it ran. */
  cop_min: number | null
  cop_max: number | null
  cd: number
  cd_from: 'stated' | 'BS EN 14825 default'
  min_modulation_ratio: number
}

/** Brief 130: a curve's seasonal COP (EER): its group's heat ÷ its electricity over the year; null with no output. */
export const readSeasonalCop = (s: SystemsResults, id: string) => {
  const g = s.groups.find((x) => x.id === id)
  // Integration (Briefs 130 × 135): its fuel includes the latent heat it gave (#99's latent_kwh), so that heat counts too.
  return g && g.fuel_kwh > 0 ? (g.served_kwh + (g.latent_kwh ?? 0)) / g.fuel_kwh : null
}

/** Brief 132: one store or pipe run's loss as its system makes it (heat from results.distribution, Rule 11). */
export interface LossResult {
  group_id: string
  kind: 'store' | 'pipe'
  id: string
  label: string | null
  end_use: 'dhw_storage_loss' | 'dhw_distribution_loss' | 'heating_distribution_loss'
  zone_id: string | null
  fuel: Fuel
  efficiency: number
  /** The heat lost, kWh a year; the part into a room; the part given while that room was being heated. */
  heat_kwh: number
  into_room_kwh: number
  useful_kwh: number
  /** The system's fuel to make it, kWh a year (its end-use line). */
  fuel_kwh: number
  fuel_w: Float64Array
  /** The method and source, in words. */
  method: string
  default_from: string | null
}

export interface LightingControlResult { zone_id: string; profile_id: string; label: string; undimmed_kwh: number; daylight_saving_kwh: number; occupancy_saving_kwh: number; kwh: number }

export interface PumpResult {
  id: string
  rated_w: number
  /** Where the rated power came from: stated W, W per kW of the capacity or of the design heat loss, or W per m² served. */
  rated_from: 'w' | 'capacity' | 'design_heat_loss' | 'floor'
  /**
   * The load at which a variable-speed pump draws its rated power, W: the capacity; or a heating system's share of its
   * rooms' design heat loss (Brief 117), when the building states design conditions; or the busiest hour (review F4:
   * with setbacks that is a morning warm-up, so it is shown, never silent).
   */
  design_w: number
  design_from: 'capacity' | 'design_heat_loss' | 'peak'
  speed: 'fixed' | 'variable'
  runs: 'continuous' | 'with_demand' | 'schedule'
  hours_run: number
  /** The months of its season, 1–12 (runs 'continuous'): as stated, or with none those with any load. */
  season_months: number[] | null
  season_from: 'stated' | 'load' | null
  /** The named source, when "Use defaults" filled the figures. */
  default_from: string | null
}

export interface OtherLoadResult {
  id: string
  kind: string
  label: string | null
  power_w: number
  runs: string
  hours_run: number
  default_from: string | null
}

export interface WaterHeaterResult {
  id: string
  cap_w: number
  storage_litres: number | null
  /** The store's heat above the cold supply when full, kWh (0 without a store). */
  usable_kwh: number
  /** The highest hour's draw, W; the hours the taps got less than they drew; what they did not get, kWh a year. */
  peak_draw_w: number
  hours_short: number
  short_kwh: number
  /** What the taps drew, and got, kWh a year (at the store). */
  draw_kwh: number
  delivered_kwh: number
  /** The least heat left in the store in any hour, kWh. */
  min_stored_kwh: number
  /** Review F5: what this result assumes, in words, to show beside it. */
  assumes: string[]
  /**
   * Review F12: a hot water capacity stated before schema 2.9 was not modelled; it is now a water heater. True when it
   * left the taps short and no store is stated, so the panel can say what changed.
   */
  short_without_store: boolean
}

/** Thrown when what the systems serve differs from the demand the model computed (Rule 9, review F2). */
export class ServedError extends Error {}
const SERVED_TOL = (kwh: number) => 1e-6 * Math.abs(kwh) + 1e-6

/**
 * Rule 9, integrand against display (review F2): what the groups serve, per service, equals the demand computed
 * independently of serving: heating and cooling from the model's results, hot water from the tap-mix over every zone.
 */
export function checkServed(groups: readonly GroupResult[], heatingKwh: number, coolingKwh: number, dhwKwh: number): void {
  for (const [service, want] of [['heating', heatingKwh], ['cooling', coolingKwh], ['dhw', dhwKwh]] as const) {
    const got = groups.filter((g) => g.service === service).reduce((a, g) => a + g.served_kwh, 0)
    if (Math.abs(got - want) > SERVED_TOL(want)) throw new ServedError(`systems serve ${got} kWh of ${service}; the building needs ${want} kWh`)
  }
}

export type SystemsAnswer = { ok: true; systems: SystemsResults } | { ok: false; missing: SystemsMissing[] }

/** The building's floor area, m²: the zones' summed. One place, read by the systems and the seam (review F8). */
/** The building's floor area: conditioned zones only (Brief 123: an unheated loft is not floor area). */
export const readDocFloorM2 = (doc: ModelDocument) => doc.zones.reduce((s, z) => s + (z.conditioning === 'unconditioned' ? 0 : z.area_m2), 0)
export const readSystemsTotalKwh = (s: SystemsResults) => FUELS.reduce((a, f) => a + s.by_fuel[f], 0)
/** The v2 delivered-energy EUI, kWh/m² a year (Rule 11: read only here; not the instant engine's, not EnergyPlus's). */
export const readSystemsEui = (s: SystemsResults) => readSystemsTotalKwh(s) / s.floor_m2  // runSystems refuses a zero floor
/** Brief 135 (M6): the end-use line a group's latent fuel goes to: a cooling system's drying, a heating system's humidifying. */
export const latentEndUse = (service: EndUse): EndUse => (service === 'cooling' ? 'cooling_latent' : 'humidification')
/** Brief 135 (M6): a group's hourly draw by end-use line, as the totals split it (Rule 11: the one split everywhere). */
export function groupDrawsByEndUse(g: GroupResult): { end_use: EndUse; w: Float64Array }[] {
  const lw = g.latent_fuel_w
  if (!lw) return [{ end_use: g.service, w: g.fuel_w }]
  const w = new Float64Array(g.fuel_w.length)
  for (let h = 0; h < w.length; h++) w[h] = g.fuel_w[h] - lw[h]
  return [{ end_use: g.service, w }, { end_use: latentEndUse(g.service), w: lw }]
}
export const readEndUseKwh = (s: SystemsResults, u: EndUse) => s.end_uses.filter((l) => l.end_use === u).reduce((a, l) => a + l.kwh, 0)
/** One entry's energy (a system's pumps, an other load, a fan), kWh: its end-use line (Brief 114 review F8, Rule 11). */
/** Brief 134: `zoneId` for a fan, whose entry id (one per system) repeats in each zone the system serves. */
export const readEntryKwh = (s: SystemsResults, u: EndUse, entryId: string, zoneId?: string) => s.ungrouped.filter((l) => l.end_use === u && l.entry_id === entryId && (zoneId == null || l.zone_id === zoneId)).reduce((a, l) => a + l.kwh, 0)

const sum = (a: Float64Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s }

/**
 * `designW` (Brief 114 review F4): each heating system's share of its rooms' design heat loss, W, when the building
 * states design conditions (designHeatLoss.ts `systemRoomsDesignW`); the pumps of a system with no capacity are sized
 * on it. Null or absent: not available.
 */
export function runSystems(doc: ModelDocument, results: ModelResults, hours: Weather['hours'], designW: ReadonlyMap<string, number> | null = null, header?: Weather['header']): SystemsAnswer {
  const H = hours.count
  const missing: SystemsMissing[] = []
  const miss = (path: string, message: string) => { if (!missing.some((m) => m.path === path)) missing.push({ path, message }) }
  const zoneIdx = new Map(doc.zones.map((z, i) => [z.id, i]))

  // ── Groups: read and check each enabled one once ────────────────────────────────────────────────────────────
  interface G { i: number; id: string; service: EndUse; label: string | null; share: number; cf: number | null; fuel: Fuel; eff: number | null; zones: number[] }
  const groups: G[] = []
  const not_modelled: SystemsResults['not_modelled'] = []
  const profileIds = new Set(doc.profiles.map((x) => x.id))
  const curveOf = new Map<number, ResolvedCurve>()
  doc.system_groups.forEach((g, i) => {
    if (!g.enabled) return
    const p = `system_groups[${i}]`
    // Brief 130: a curve in place of the fixed efficiency (read once; the run read the same for its capacity).
    if (g.performance != null) {
      const a = resolveCurve(doc, i, hours)
      if (!a.ok) for (const m of a.issues) miss(m.path, m.message)
      else curveOf.set(i, a.curve)
      if (g.efficiency_metric != null) not_modelled.push({ path: `${p}.efficiency_metric`, what: `stated ${g.service === 'cooling' ? 'SEER' : 'SCOP'} ${g.efficiency_metric} (the performance curve is used)` })
    }
    // Brief 120: a heating or cooling system's capacity limits its zones in the run, a hot water system's its water
    // heater (below); on other services it is not used.
    if (g.capacity_kw != null && g.service !== 'heating' && g.service !== 'cooling' && g.service !== 'dhw') not_modelled.push({ path: `${p}.capacity_kw`, what: 'capacity' })
    if (g.service === 'dhw' && g.capacity_kw != null && !(g.capacity_kw > 0)) miss(`${p}.capacity_kw`, 'must be above 0 (kW), or left empty for no limit')
    if (g.control_mechanism != null) not_modelled.push({ path: `${p}.control_mechanism`, what: 'control mechanism' })
    // Not used, so not refused when it names a schedule the building lacks (today's library schedules are not carried
    // over); the panel lists it either way.
    if (g.control_schedule_ref != null) not_modelled.push({ path: `${p}.control_schedule_ref`, what: profileIds.has(g.control_schedule_ref) ? 'control schedule' : `control schedule "${g.control_schedule_ref}" (not in this building)` })
    const service = g.service as EndUse
    const thin = service === 'lighting' || service === 'small_power' || service === 'auxiliary'
    if (!(g.share_pct >= 0 && g.share_pct <= 100)) miss(`${p}.share_pct`, 'must be 0 to 100')
    const fuel = g.source == null ? null : SOURCE_FUEL[g.source]
    if (g.source == null) miss(`${p}.source`, 'required: what the system runs on')
    else if (!fuel) miss(`${p}.source`, `unknown source "${g.source}" (${Object.keys(SOURCE_FUEL).join(', ')})`)
    let eff: number | null = null
    if (!thin && g.share_pct > 0 && g.performance == null) {
      eff = g.efficiency_metric
      if (eff == null) miss(`${p}.efficiency_metric`, `required: the system's ${service === 'cooling' ? 'SEER' : 'efficiency or SCOP'}`)
      else if (!(eff > 0)) miss(`${p}.efficiency_metric`, 'must be above 0')
    }
    if (thin && fuel && fuel !== 'electricity') miss(`${p}.source`, `${service.replace('_', ' ')} runs on electricity`)
    // The control factor only splits a zone's electricity between the groups sharing it (as today); with one group it
    // has no effect, so it may be left out. Sharing groups must state it (checked below; review F3).
    const cf = thin ? (g.control_factor ?? null) : 1
    if (thin && cf != null && !(cf >= 0)) miss(`${p}.control_factor`, 'must be ≥ 0')
    groups.push({ i, id: g.id, service, label: g.label ?? null, share: g.share_pct, cf, fuel: fuel ?? 'electricity', eff, zones: g.zones.map((z) => zoneIdx.get(z)!) })
  })
  const covering = (service: EndUse, zi: number) => groups.filter((g) => g.service === service && g.zones.includes(zi))
  const sharesOk = (service: EndUse, zi: number, what: string) => {
    const gs = covering(service, zi)
    const zone = doc.zones[zi]
    if (gs.length === 0) { miss(`zones[${zi}].${service}`, `no ${what} system serves ${zone.name || zone.id}`); return false }
    const total = gs.reduce((s, g) => s + g.share, 0)
    if (Math.abs(total - 100) >= SHARE_TOLERANCE_PCT) {
      miss(`zones[${zi}].${service}`, `the ${what} systems serving ${zone.name || zone.id} share ${+total.toFixed(1)} %, not 100 %`)
      return false
    }
    return true
  }

  // ── Service setpoints: the zones' setpoints are the run's. A custom service setpoint needs a second run. ────────
  for (const s of ['heating', 'cooling'] as const) {
    if (doc.services[s].setpoint_mode === 'custom') miss(`services.${s}.setpoint_mode`, `a ${s} setpoint different from the zones' is not modelled yet (Brief 107)`)
  }

  // ── Gains and ventilation, from the same functions as the demand run ─────────────────────────────────────────
  let gains: ReturnType<typeof zoneGains> = []
  let vent: ReturnType<typeof zoneVentilation> = []
  try { gains = zoneGains(doc, hours, header) } catch (e) { if (e instanceof GainsError) miss(e.path, e.message.slice(e.path.length + 2)); else throw e }
  // Brief 134: a CO₂ balance counts the air the run says each room already gets (ZoneResults.co2_air), as the run did.
  const co2Air = results.zones.map((z) => z.co2_air?.m3s ?? null)
  try { vent = zoneVentilation(doc, hours, co2Air) } catch (e) { if (e instanceof VentilationError) miss(e.path, e.message.slice(e.path.length + 2)); else throw e }

  // ── Heating and cooling: which zones have demand, and are they served ───────────────────────────────────────
  const demand: { zi: number; service: 'heating' | 'cooling'; w: Float64Array; kwh: number }[] = []
  results.zones.forEach((z, zi) => {
    for (const service of ['heating', 'cooling'] as const) {
      const w = service === 'heating' ? z.hourly.heating_w : z.hourly.cooling_w
      const kwh = sum(w) / 1000
      if (kwh > 0 && sharesOk(service, zi, service)) demand.push({ zi, service, w, kwh })
    }
  })

  // ── Brief 135: latent cooling and humidification (moisture.ts), each its own demand, served by the zone's cooling
  // (heating) systems by their shares at their efficiency. A stated latent input with no moisture balance is listed.
  const latentDemand: { zi: number; service: 'heating' | 'cooling'; kind: 'cooling_latent' | 'humidification'; w: Float64Array; kwh: number }[] = []
  results.zones.forEach((z, zi) => {
    const m = readZoneMoisture(z)
    if (!m) return
    for (const [kind, service, w] of [['cooling_latent', 'cooling', m.hourly.latent_cooling_w], ['humidification', 'heating', m.hourly.humidification_w]] as const) {
      const kwh = sum(w) / 1000
      if (kwh > 0 && sharesOk(service, zi, service)) latentDemand.push({ zi, service, kind, w, kwh })
    }
  })
  doc.zones.forEach((z, zi) => {
    if (z.moisture) return
    z.ventilation.forEach((v, j) => { if (v.enabled && v.recovery_latent_pct != null) not_modelled.push({ path: `zones[${zi}].ventilation[${j}].recovery_latent_pct`, what: 'latent heat recovery (the room has no moisture balance)' }) })
    const oi = z.profile_refs.occupancy != null ? doc.profiles.findIndex((p) => p.id === z.profile_refs.occupancy) : -1
    const op = oi >= 0 ? doc.profiles[oi] : null
    if (op && op.kind === 'occupancy' && op.latent_w_per_person != null && !not_modelled.some((x) => x.path === `profiles[${oi}].latent_w_per_person`)) {
      not_modelled.push({ path: `profiles[${oi}].latent_w_per_person`, what: 'people\'s latent heat (no moisture balance in the rooms that use it)' })
    }
  })

  // ── Hot water: per zone, served by the hot water groups covering it ─────────────────────────────────────────
  const dhwGroups = groups.filter((g) => g.service === 'dhw')
  let dhwInfo: SystemsResults['dhw'] = null
  const dhwDemand: { zi: number; w: Float64Array; kwh: number }[] = []
  let pumpW = 0
  let dhwNeeded = 0  // the tap-mix over every zone, independent of which zones are served (review F2)
  // Brief 112: hot water use is the spaces' (each occupancy profile's `dhw`), the heater's temperatures the building's.
  const anyUse = doc.zones.some((_, zi) => hotWaterUse(doc, zi) != null)
  // Hot water use stated with no system to serve it is named, not dropped (review F1), and a system with no use is named.
  if (dhwGroups.length === 0 && anyUse) miss('services.dhw', 'hot water use is stated on a space but no hot water system serves it')
  if (dhwGroups.length > 0 && !anyUse) miss('services.dhw', 'a hot water system is installed but no space states its hot water use (litres a day per person or per m²)')
  if (dhwGroups.length > 0) {
    const pump = doc.services.dhw.circulation_pump_w
    if (pump == null) miss('services.dhw.circulation_pump_w', 'required: a hot water system is installed')
    else if (!(pump >= 0)) miss('services.dhw.circulation_pump_w', 'must be ≥ 0')
    // Brief 120: one calculation of each zone's hot water (hotWater.ts), shared with the plant that heats it first.
    const a = zoneHotWater(doc, gains, H, hours)
    if (!a.ok) for (const m of a.issues) miss(m.path, m.message)
    else if (a.hw) {
      let total = 0
      a.hw.zones.forEach((z, zi) => {
        if (!z) return
        dhwNeeded += z.kwh  // the tap-mix over every zone, independent of which zones are served (review F2)
        if (!sharesOk('dhw', zi, 'hot water')) return
        dhwDemand.push({ zi, w: z.w, kwh: z.kwh })
        total += z.kwh
      })
      dhwInfo = { hot_fraction: a.hw.hot_fraction, demand_kwh: total }
      pumpW = pump ?? 0
    }
  }

  // ── Fans ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const ungrouped: SystemsResults['ungrouped'] = []
  // Brief 134: fans.ts, from the SFP or the fan's pressure and efficiency, and the flow each hour (part-load curves).
  const fanRun = runFans(doc, vent, gains, H, miss, not_modelled, co2Air, results.zones.map((z) => z.co2_air?.leakage ?? null))
  for (const l of fanRun.lines) ungrouped.push({ end_use: 'fans', ...l })

  // Thin services: where groups name a zone, their shares must total 100 % (today's _validateShares). Without a group,
  // the electricity still counts (it is the gains'), under no group.
  doc.zones.forEach((_, zi) => {
    for (const [service, what] of [['lighting', 'lighting'], ['small_power', 'small power'], ['auxiliary', 'auxiliary']] as const) {
      const gs = covering(service, zi)
      if (gs.length > 0) sharesOk(service, zi, what)
      if (gs.length > 1) for (const g of gs) if (g.cf == null) miss(`system_groups[${g.i}].control_factor`, `required: ${what} systems sharing a zone are split by share × control factor`)
    }
  })
  doc.zones.forEach((z, zi) => z.ventilation.forEach((v, j) => {
    if (v.enabled && v.defrost_penalty_kwh != null) not_modelled.push({ path: `zones[${zi}].ventilation[${j}].defrost_penalty_kwh`, what: 'defrost penalty' })
  }))
  const floor_m2 = readDocFloorM2(doc)
  if (!(floor_m2 > 0)) miss('zones', 'the building has no floor area, so it has no EUI')
  // Brief 114: the controller on each entry is recorded and shown, and changes no number yet. A window rule is used
  // under weather-driven air (Brief 115); under today's method it is stated and not used. One line each, so nothing
  // stated is silently dropped.
  const weatherAir = doc.building.air.method === 'weather_driven'
  doc.controls.forEach((c, i) => {
    not_modelled.push({ path: `controls[${i}].controller`, what: 'controller (recorded, not yet used in the calculation)' })
    if (c.target.kind === 'window' && !weatherAir) not_modelled.push({ path: `controls[${i}]`, what: 'window rule (used only with weather-driven air)' })
  })
  // Brief 114, no double count (review F6): an old auxiliary load named for pumps (or circulators) beside system pumps,
  // or for lifts or external lighting beside an other load of that kind, is refused by name. Names are all an old
  // auxiliary profile has to go on; one named otherwise is not caught, and the Controls view lists both side by side.
  {
    const used = new Set(doc.zones.flatMap((z) => z.profile_refs.auxiliary))
    const anyPumps = doc.system_groups.some((g) => g.enabled && g.pumps != null)
    const kinds = new Set(doc.other_loads.map((o) => o.kind))
    const checks: [boolean, RegExp, string][] = [
      [anyPumps, /pump|circulat/i, 'pumps, and the systems state their own pumps'],
      [kinds.has('lift'), /lift|elevator/i, 'lifts, and an other building load is a lift'],
      [kinds.has('external_lighting'), /extern|outdoor|car ?park/i, 'external lighting, and an other building load is external lighting'],
    ]
    doc.profiles.forEach((p, i) => {
      if (p.kind !== 'auxiliary' || !used.has(p.id)) return
      const name = `${p.id} ${p.label ?? ''}`
      for (const [on, re, what] of checks) if (on && re.test(name)) miss(`profiles[${i}]`, `the auxiliary load "${p.label ?? p.id}" counts ${what}: it would be counted twice; remove one`)
    })
    // Review F7: the pumps' heat into the water is not counted (Brief 114); stated whenever pumps are.
    if (anyPumps) not_modelled.push({ path: 'system_groups[].pumps', what: 'pump heat into the water (not counted)' })
  }

  // Brief 132: each stated store and pipe run is made by its system, at its efficiency.
  const dist = readDistribution(results)
  for (const e of dist) {
    const g = groups.find((x) => x.id === e.group_id)
    if (!g) continue  // the run takes only enabled systems' losses
    const sg = doc.system_groups[g.i]
    if (curveOf.has(g.i)) continue  // Integration (Briefs 130 × 132): made at its curve's hourly COP, below
    if (sg.efficiency_metric == null) miss(`system_groups[${g.i}].efficiency_metric`, `required: the system's efficiency, to make its ${e.kind === 'store' ? 'store\'s standing loss' : 'pipework loss'}`)
    else if (!(sg.efficiency_metric > 0)) miss(`system_groups[${g.i}].efficiency_metric`, 'must be above 0')
  }
  // Review M2 (Low): an old equipment or auxiliary load named for pipes (or circulation) in a zone that now has a store
  // or pipework loss may count the same heat twice. Names are all it goes on; noted, not refused.
  {
    const lossZones = new Set(dist.map((e) => e.zone_id).filter((z): z is string => z != null))
    const named = /pipe|circulat|distribution/i
    doc.profiles.forEach((pf, i) => {
      if (pf.kind !== 'equipment' && pf.kind !== 'auxiliary') return
      if (!named.test(`${pf.id} ${pf.label ?? ''}`)) return
      const zs = doc.zones.filter((z) => lossZones.has(z.id) && (z.profile_refs.equipment.includes(pf.id) || z.profile_refs.auxiliary.includes(pf.id)))
      if (zs.length) not_modelled.push({ path: `profiles[${i}]`, what: `the ${pf.kind} gain "${pf.label ?? pf.id}" is named for pipes, in ${zs.map((z) => `"${z.id}"`).join(', ')} beside the stated store or pipework loss: if it is the same heat it is counted twice` })
    })
  }
  if (dist.length && results.plants?.length) not_modelled.push({ path: 'system_groups[].pipework', what: 'store and pipework losses are not taken from a heating plant\'s capacity or its hot-water-first reservation (they are added to its fuel)' })

  if (missing.length) return { ok: false, missing }

  // ── Draw: each group's energy, hour by hour ──────────────────────────────────────────────────────────────────
  const out = new Map<number, GroupResult>()
  const groupOut = (g: G): GroupResult => {
    let r = out.get(g.i)
    if (!r) { r = { id: g.id, service: g.service, label: g.label, fuel: g.fuel, efficiency: g.eff, served_kwh: 0, fuel_kwh: 0, fuel_w: new Float64Array(H) }; out.set(g.i, r) }
    return r
  }
  // Brief 114: the heat each heating, cooling and hot water system gives each hour, W (its pumps' load).
  const servedW = new Map<number, Float64Array>()
  const servedOf = (g: G) => { let a = servedW.get(g.i); if (!a) { a = new Float64Array(H); servedW.set(g.i, a) } return a }
  const zone_demand: SystemsResults['zone_demand'] = []
  const serve = (service: 'heating' | 'cooling' | 'dhw', zi: number, w: Float64Array, kwh: number) => {
    zone_demand.push({ zone_id: doc.zones[zi].id, service, kwh })
    for (const g of covering(service, zi)) {
      if (g.share === 0) continue
      const r = groupOut(g)
      const f = g.share / 100
      r.served_kwh += kwh * f
      const sv = servedOf(g)
      const cv = curveOf.has(g.i)  // Brief 130: its electricity follows its curve, below
      for (let h = 0; h < H; h++) { if (!cv) r.fuel_w[h] += (w[h] * f) / g.eff!; sv[h] += w[h] * f }
    }
  }
  // Review F1 (Linzie, 16 Nov 19:48, "the boiler tops up"): a zone served by a system with a capacity takes from it what
  // the run recorded it gave (results.plants[].zones, Rule 11), and its systems with no capacity take the rest of the
  // zone's heating (cooling) in proportion to their shares. Without capacities this is each system's share, as before.
  const given = new Map<string, Float64Array>()
  for (const p of results.plants ?? []) for (const z of p.zones) given.set(`${p.id}|${z.zone_id}`, z.given_w)
  for (const d of demand) {
    const zid = doc.zones[d.zi].id
    const gs = covering(d.service, d.zi).filter((g) => g.share > 0)
    const capped = gs.filter((g) => given.has(`${g.id}|${zid}`))
    if (!capped.length) { serve(d.service, d.zi, d.w, d.kwh); continue }
    zone_demand.push({ zone_id: zid, service: d.service, kwh: d.kwh })
    const rest = Float64Array.from(d.w)
    const put = (g: G, w: ArrayLike<number>) => {
      const r = groupOut(g)
      const sv = servedOf(g)
      let k = 0
      const cv = curveOf.has(g.i)
      for (let h = 0; h < H; h++) { k += w[h]; if (!cv) r.fuel_w[h] += w[h] / g.eff!; sv[h] += w[h] }
      r.served_kwh += k / 1000
    }
    for (const g of capped) {
      const w = given.get(`${g.id}|${zid}`)!
      put(g, w)
      for (let h = 0; h < H; h++) rest[h] -= w[h]
    }
    const free = gs.filter((g) => !capped.includes(g))
    const fs = free.reduce((a, g) => a + g.share, 0)
    for (let h = 0; h < H; h++) if (Math.abs(rest[h]) < 1e-6 * (Math.abs(d.w[h]) + 1)) rest[h] = 0
    if (fs > 0) for (const g of free) put(g, rest.map((x) => (x * g.share) / fs))
  }
  // Review F10 (Rule 11): a system with a capacity serves exactly what the run says it delivered; one quantity, checked.
  for (const p of results.plants ?? []) {
    const g = groups.find((x) => x.id === p.id)
    const served = g ? out.get(g.i)?.served_kwh ?? 0 : 0
    if (Math.abs(served - p.delivered_kwh) > SERVED_TOL(p.delivered_kwh)) throw new ServedError(`"${p.id}" serves ${served} kWh, but the run says it delivered ${p.delivered_kwh} kWh`)
  }
  // Brief 120: a hot water system with its heater's output takes its share of every zone's draw into one store; the
  // others serve each zone's draw as before. What a short heater's taps did not get is not served (Rule 9: it is
  // taken off the need below, and shown).
  const heaterOf = (g: G) => { const sg = doc.system_groups[g.i]; return g.service === 'dhw' && sg.capacity_kw != null ? sg : null }
  const draws = new Map<number, Float64Array>()
  const priorityFrac = new Map<string, Float64Array>()
  for (const p of results.plants ?? []) if (p.hot_water_id && p.hot_water_given_frac) priorityFrac.set(p.hot_water_id, p.hot_water_given_frac)
  let dhwShortW = 0
  for (const d of dhwDemand) {
    zone_demand.push({ zone_id: doc.zones[d.zi].id, service: 'dhw', kwh: d.kwh })
    for (const g of covering('dhw', d.zi)) {
      if (g.share === 0) continue
      const f = g.share / 100
      if (heaterOf(g)) {
        let a = draws.get(g.i)
        if (!a) { a = new Float64Array(H); draws.set(g.i, a) }
        for (let h = 0; h < H; h++) a[h] += d.w[h] * f
        continue
      }
      const r = groupOut(g)
      // Review F6: hot water heated first by a plant gets only what the plant had that hour.
      const gf = priorityFrac.get(g.id)
      const sv = servedOf(g)
      if (!gf) {
        r.served_kwh += d.kwh * f
        for (let h = 0; h < H; h++) { r.fuel_w[h] += (d.w[h] * f) / g.eff!; sv[h] += d.w[h] * f }
        continue
      }
      let k = 0
      for (let h = 0; h < H; h++) { const w = d.w[h] * f * gf[h]; k += w; r.fuel_w[h] += w / g.eff!; sv[h] += w; dhwShortW += d.w[h] * f - w }
      r.served_kwh += k / 1000
    }
  }
  const water_heaters: WaterHeaterResult[] = []
  let dhwShortKwh = dhwShortW / 1000
  for (const g of groups) {
    const draw = draws.get(g.i)
    const sg = heaterOf(g)
    if (!draw || !sg) continue
    const store = doc.services.dhw.storage_setpoint_c!, cold = doc.services.dhw.cold_supply_temp_c!
    // Brief 132: the heater keeps its own store and pipes hot first; the taps get its output less that hour's losses.
    const own = dist.filter((e) => e.group_id === g.id && (e.kind === 'store' || e.end_use === 'dhw_distribution_loss'))
    let cap: number | Float64Array = sg.capacity_kw! * 1000
    if (own.length) {
      const c = new Float64Array(H).fill(cap)
      for (const e of own) for (let h = 0; h < H; h++) c[h] -= e.heat_w[h]
      for (let h = 0; h < H; h++) c[h] = Math.max(0, c[h])
      cap = c
    }
    const run = waterHeater(draw, cap, sg.storage_litres ?? 0, store, cold)
    const r = groupOut(g)
    const sv = servedOf(g)
    let drawn = 0, short = 0, hrs = 0, peak = 0, minS = Infinity
    for (let h = 0; h < H; h++) {
      drawn += draw[h]; short += run.short_w[h]; peak = Math.max(peak, draw[h]); minS = Math.min(minS, run.stored_kwh[h])
      if (run.short_w[h] > 1e-9) hrs++
      r.fuel_w[h] += run.heater_w[h] / g.eff!
      sv[h] += run.heater_w[h]  // the heater's own output (it refills the store), what its pumps move
    }
    r.served_kwh += (drawn - short) / 1000
    dhwShortKwh += short / 1000
    // Review F5: what the store calculation assumes, shown beside its result; a stated store's standing loss is not modelled.
    if (sg.storage_litres != null && sg.store_loss == null) not_modelled.push({ path: `system_groups[${g.i}].storage_litres`, what: 'store standing loss (none stated)' })
    water_heaters.push({
      assumes: ['all of the store usable at the store temperature', 'each hour\'s draw spread evenly over the hour (a burst inside an hour is not seen, so short hours are a floor)', own.length ? 'its store and pipework losses met first, from its output' : 'no standing loss', 'the year starts as it ends'],
      id: g.id, cap_w: sg.capacity_kw! * 1000, storage_litres: sg.storage_litres ?? null, usable_kwh: run.usable_kwh,
      peak_draw_w: peak, hours_short: hrs, short_kwh: short / 1000, draw_kwh: drawn / 1000, delivered_kwh: (drawn - short) / 1000, min_stored_kwh: H ? minS : 0,
      short_without_store: hrs > 0 && sg.storage_litres == null,
    })
  }
  checkServed([...out.values()], readBuildingHeatingKwh(results), readBuildingCoolingKwh(results), dhwNeeded - dhwShortKwh)
  // Integration (Briefs 130 × 135): each curve system's latent heat each hour, W (its fuel is made with the curve, below).
  const latentHeat = new Map<number, Float64Array>()
  const latentHeatOf = (g: G) => { let a = latentHeat.get(g.i); if (!a) { a = new Float64Array(H); latentHeat.set(g.i, a) } return a }
  // Brief 135: latent lines, served after the sensible check (they are not in served_kwh) and before the pumps (which
  // move the coil's whole load). A system's capacity does not limit them (stated).
  for (const d of latentDemand) {
    zone_demand.push({ zone_id: doc.zones[d.zi].id, service: d.kind, kwh: d.kwh })
    for (const g of covering(d.service, d.zi)) {
      if (g.share === 0) continue
      const r = groupOut(g)
      const f = g.share / 100
      r.latent_kwh = (r.latent_kwh ?? 0) + d.kwh * f
      const sv = servedOf(g)
      const lw = (r.latent_fuel_w ??= new Float64Array(H))
      if (curveOf.has(g.i)) {
        // Integration (Briefs 130 × 135): a curve system's latent heat is part of the output its curve sees (once, in sv);
        // its fuel is made there, at each hour's COP (EER), and split back to this line.
        const lh = latentHeatOf(g)
        for (let h = 0; h < H; h++) { lh[h] += d.w[h] * f; sv[h] += d.w[h] * f }
      } else for (let h = 0; h < H; h++) { const q = (d.w[h] * f) / g.eff!; r.fuel_w[h] += q; lw[h] += q; sv[h] += d.w[h] * f }
      const sg = doc.system_groups[g.i]
      if (sg.capacity_kw != null && !not_modelled.some((x) => x.path === `system_groups[${g.i}].capacity_kw`)) not_modelled.push({ path: `system_groups[${g.i}].capacity_kw`, what: 'capacity limit on latent cooling or humidification (Brief 135: not limited)' })
    }
  }
  // Rule 9, integrand against display: the latent served is the moisture balances' latent total.
  for (const [service, want] of [['cooling', readBuildingLatentCoolingKwh(results)], ['heating', readBuildingHumidificationKwh(results)]] as const) {
    const got = [...out.values()].filter((g) => g.service === service).reduce((a, g) => a + (g.latent_kwh ?? 0), 0)
    if (Math.abs(got - want) > SERVED_TOL(want)) throw new ServedError(`systems serve ${got} kWh of latent ${service}; the rooms' moisture balances need ${want} kWh`)
  }
  // Integration (Briefs 130 × 132): a curve system's pipework heat each hour, summed over its runs (null: none).
  const curveLossFuel = new Map<string, { heat_w: Float64Array; fuel_w: Float64Array }>()
  const curveLossHeat = (id: string) => {
    const es = dist.filter((e) => e.group_id === id)
    if (!es.length) return null
    const a = new Float64Array(H)
    for (const e of es) for (let h = 0; h < H; h++) a[h] += e.heat_w[h]
    return a
  }
  // Brief 130: each curve system's electricity from the heat (cooling) it gave each hour, at that hour's COP (EER).
  const curves: CurveResult[] = []
  for (const g of groups) {
    const c = curveOf.get(g.i)
    if (!c) continue
    const sv = servedW.get(g.i) ?? new Float64Array(H)
    // Integration (Briefs 130 × 132 × 135): the curve sees each hour's whole output, once: the rooms' heat (cooling), the
    // latent heat it also gave (already in sv) and its pipework losses. Each part's fuel is its share of the hour's fuel
    // (one COP per hour for all of it): the latent part to its own line, the loss part to the loss lines.
    const lossW = curveLossHeat(g.id)
    const tot = lossW ? Float64Array.from(sv, (v, h) => v + lossW[h]) : sv
    const run = curveFuel(c, tot, results.plants?.find((p) => p.id === g.id)?.flow_c_h ?? null)
    const r = groupOut(g)
    const lh = latentHeat.get(g.i) ?? null
    const lf = lh ? (r.latent_fuel_w ??= new Float64Array(H)) : null
    const lossF = lossW ? new Float64Array(H) : null
    for (let h = 0; h < H; h++) {
      if (!(tot[h] > 0)) continue
      const k = run.fuel_w[h] / tot[h]
      r.fuel_w[h] += k * sv[h]
      if (lf) lf[h] += k * lh![h]
      if (lossF) lossF[h] = k * lossW![h]
    }
    if (lossF) curveLossFuel.set(g.id, { heat_w: lossW!, fuel_w: lossF })
    let on = 0, outside = 0, cmin = Infinity, cmax = -Infinity, kmin = Infinity, kmax = -Infinity
    for (let h = 0; h < H; h++) {
      const cap = c.cap_w ? c.cap_w[h] : c.cap_const_w!
      cmin = Math.min(cmin, cap); cmax = Math.max(cmax, cap)
      if (!(tot[h] > 0)) continue
      on++; if (c.outside[h]) outside++
      kmin = Math.min(kmin, c.cop[h]); kmax = Math.max(kmax, c.cop[h])
    }
    curves.push({
      id: g.id, kind: c.kind, method: c.method, assumes: [...c.assumes, ...(lossW ? ['its pipework losses are part of each hour\'s output and made at that hour\'s COP'] : []), ...(lh ? ['the latent heat it gives (drying or humidifying) is part of each hour\'s output and made at that hour\'s COP (EER)'] : [])], cop_h: run.cop_h, stated_metric: doc.system_groups[g.i].efficiency_metric,
      hours_running: on, hours_cycling: run.hours_cycling, hours_outside_table: outside, hours_above_capacity: run.hours_above_capacity,
      cap_min_w: H ? cmin : 0, cap_max_w: H ? cmax : 0, cop_min: on ? kmin : null, cop_max: on ? kmax : null,
      cd: c.cd, cd_from: c.cd_from, min_modulation_ratio: c.min_modulation_ratio,
    })
  }
  if (dhwDemand.length && pumpW > 0) ungrouped.push({ end_use: 'dhw_circulation', zone_id: null, entry_id: null, kwh: (pumpW * H) / 1000, w: new Float64Array(H).fill(pumpW) })

  // ── Brief 114: each system's pumps, from the heat it gave each hour ─────────────────────────────────────────────
  const pumps: PumpResult[] = []
  const pumpMissing: SystemsMissing[] = []
  for (const g of groups) {
    const sg = doc.system_groups[g.i]
    const pu = sg.pumps
    if (pu == null) continue
    const p = `system_groups[${g.i}].pumps`
    const load = servedW.get(g.i) ?? new Float64Array(H)
    let peak = 0
    for (let h = 0; h < H; h++) peak = Math.max(peak, load[h])
    const capW = sg.capacity_kw != null && (g.service === 'heating' || g.service === 'cooling' || g.service === 'dhw') ? sg.capacity_kw * 1000 : null
    const dhlW = g.service === 'heating' ? designW?.get(g.id) ?? null : null
    const design_w = capW ?? (dhlW != null && dhlW > 0 ? dhlW : peak)
    const design_from: PumpResult['design_from'] = capW != null ? 'capacity' : dhlW != null && dhlW > 0 ? 'design_heat_loss' : 'peak'
    let rated_w: number, rated_from: PumpResult['rated_from']
    if ('w' in pu.power) { rated_w = pu.power.w; rated_from = 'w' }
    else if ('w_per_kw_capacity' in pu.power) {
      // Review F4: never rated on the busiest hour (with setbacks, a warm-up about twice the design size).
      if (design_from === 'peak') { pumpMissing.push({ path: `${p}.power`, message: g.service === 'heating' ? 'W per kW needs the system\'s capacity (kW), or the building\'s design conditions for its design heat loss' : 'W per kW needs the system\'s capacity (kW)' }); continue }
      rated_w = (pu.power.w_per_kw_capacity * design_w) / 1000; rated_from = design_from === 'capacity' ? 'capacity' : 'design_heat_loss'
    }
    else { rated_w = pu.power.w_per_m2 * g.zones.reduce((a, zi) => a + doc.zones[zi].area_m2, 0) * (g.share / 100); rated_from = 'floor' }
    let sched: Float64Array | null = null
    if (pu.runs === 'schedule') {
      if (pu.schedule_ref == null) { pumpMissing.push({ path: `${p}.schedule_ref`, message: 'required: the schedule the pumps run to' }); continue }
      try { sched = scheduleFractions(doc, pu.schedule_ref, hours, `${p}.schedule_ref`) } catch (e) { if (e instanceof ScheduleError) { pumpMissing.push({ path: e.path, message: e.message.slice(e.path.length + 2) }); continue } throw e }
    }
    const run = runPumps(rated_w, pu.speed, pu.runs, load, design_w, hours.month, sched, pu.season_months)
    ungrouped.push({ end_use: 'pumps', zone_id: null, entry_id: g.id, kwh: sum(run.w) / 1000, w: run.w })
    let season: number[] | null = null, season_from: PumpResult['season_from'] = null
    if (pu.runs === 'continuous' && pu.season_months != null) { season = [...pu.season_months].sort((a, b) => a - b); season_from = 'stated' }
    else if (pu.runs === 'continuous') { const m = new Set<number>(); for (let h = 0; h < H; h++) if (load[h] > 0) m.add(hours.month[h]); season = [...m].sort((a, b) => a - b); season_from = 'load' }
    pumps.push({ id: g.id, rated_w, rated_from, design_w, design_from, speed: pu.speed, runs: pu.runs, hours_run: run.hours_run, season_months: season, season_from, default_from: pu.default_from })
  }
  // ── Brief 114: other loads outside the rooms (lifts, external lighting); their heat warms no room ─────────────────
  const other_loads: OtherLoadResult[] = []
  doc.other_loads.forEach((o, i) => {
    const p = `other_loads[${i}]`
    let sched: Float64Array | null = null
    if (o.schedule_ref != null) {
      try { sched = scheduleFractions(doc, o.schedule_ref, hours, `${p}.schedule_ref`) } catch (e) { if (e instanceof ScheduleError) { pumpMissing.push({ path: e.path, message: e.message.slice(e.path.length + 2) }); return } throw e }
    } else if (o.runs === 'schedule') { pumpMissing.push({ path: `${p}.schedule_ref`, message: 'required: the schedule it runs to' }); return }
    const w = new Float64Array(H)
    let hrs = 0
    for (let h = 0; h < H; h++) {
      const r = o.runs === 'continuous' ? 1 : o.runs === 'schedule' ? sched![h] : (isDark(hours, h) ? 1 : 0) * (sched ? sched[h] : 1)
      w[h] = o.power_w * r
      hrs += r
    }
    ungrouped.push({ end_use: 'auxiliary', zone_id: null, entry_id: o.id, kwh: sum(w) / 1000, w })
    other_loads.push({ id: o.id, kind: o.kind, label: o.label ?? null, power_w: o.power_w, runs: o.runs, hours_run: hrs, default_from: o.default_from })
  })
  if (pumpMissing.length) return { ok: false, missing: pumpMissing }

  // Brief 137: the lighting controls' lines, read from the gains (daylight.ts lightingControlKwh, the one read).
  const lighting_controls: LightingControlResult[] = []
  doc.zones.forEach((zone, zi) => {
    for (const g of gains[zi]?.gains ?? []) if (g.controls) lighting_controls.push({ zone_id: zone.id, profile_id: g.profile_id, label: g.controls.label, ...lightingControlKwh(g.controls.undimmed_electric_w, g.controls.daylight_multiplier, g.controls.fo) })
    if (zone.daylight && !(gains[zi]?.gains ?? []).some((g) => g.controls?.daylight_multiplier)) not_modelled.push({ path: `zones[${zi}].daylight`, what: 'daylight geometry (no lighting system dims to daylight here)' })
    else if (zone.daylight) {
      const listed = new Set(zone.daylight.window_surface_ids)
      const other = doc.surfaces.filter((s) => s.kind === 'glazing' && s.zone_a === zone.id && s.zone_b === 'outside' && s.area_m2 > 0 && !listed.has(s.id))
      if (other.length) not_modelled.push({ path: `zones[${zi}].daylight.window_surface_ids`, what: `daylight through ${other.map((s) => s.id).join(', ')} (not on the room's window wall, so not counted: the dimming is conservative)` })
    }
    // Integration (Briefs 136 × 137): the daylight's obstruction is its stated angle; the stated neighbours are not read.
    if (zone.daylight && doc.obstructions && (doc.obstructions.blocks.length || doc.obstructions.trees.length || doc.obstructions.self_shading)) not_modelled.push({ path: `zones[${zi}].daylight.obstruction_deg`, what: `the neighbours, trees and wings in obstructions for daylight (the daylight takes its stated obstruction angle, ${zone.daylight.obstruction_deg}°; the obstructions shade only the sun and sky on the surfaces)` })
  })

  // Lighting, small power, auxiliary: the gains' electricity, split by share × control factor.
  const THIN: [GainKind, EndUse][] = [['lighting', 'lighting'], ['equipment', 'small_power'], ['auxiliary', 'auxiliary']]
  doc.zones.forEach((zone, zi) => {
    const zg = gains[zi]
    if (!zg) return
    for (const [kind, service] of THIN) {
      const e = new Float64Array(H)
      for (const g of zg.gains) if (g.kind === kind && g.electric_w) for (let h = 0; h < H; h++) e[h] += g.electric_w[h]
      const kwh = sum(e) / 1000
      if (!(kwh > 0)) continue
      const gs = covering(service, zi)
      const weights = gs.map((g) => (g.share / 100) * (g.cf ?? 1))  // null only with one group, where it cancels
      const wt = weights.reduce((a, b) => a + b, 0)
      if (wt > 0) {
        gs.forEach((g, k) => {
          if (weights[k] === 0) return
          const r = groupOut(g)
          const f = weights[k] / wt
          r.served_kwh += kwh * f
          for (let h = 0; h < H; h++) r.fuel_w[h] += e[h] * f
        })
      } else ungrouped.push({ end_use: service, zone_id: zone.id, entry_id: null, kwh, w: e })
    }
  })

  // ── Brief 132: store and pipework losses, made by their system at its efficiency ────────────────────────────────
  const losses: LossResult[] = []
  for (const e of dist) {
    const g = groups.find((x) => x.id === e.group_id)
    if (!g) continue
    const cl = curveLossFuel.get(g.id)
    const fw = new Float64Array(H)
    let eff: number
    if (cl) {
      // Integration (Briefs 130 × 132): its share of the curve's fuel for the losses each hour; efficiency = heat ÷ fuel.
      for (let h = 0; h < H; h++) if (cl.heat_w[h] > 0) fw[h] = (cl.fuel_w[h] * e.heat_w[h]) / cl.heat_w[h]
      const f = sum(fw)
      eff = f > 0 ? sum(e.heat_w) / f : 0
    } else {
      eff = doc.system_groups[g.i].efficiency_metric!
      for (let h = 0; h < H; h++) fw[h] = e.heat_w[h] / eff
    }
    losses.push({
      group_id: e.group_id, kind: e.kind, id: e.id, label: e.label, end_use: e.end_use, zone_id: e.zone_id, fuel: g.fuel, efficiency: eff,
      heat_kwh: e.kwh, into_room_kwh: e.into_room_kwh, useful_kwh: e.useful_kwh, fuel_kwh: sum(fw) / 1000, fuel_w: fw,
      method: cl ? `${e.method}; made at its heat pump's hourly COP from its performance curve (Brief 130, BS EN 14825 part load), as part of that hour's output` : e.method, default_from: e.default_from,
    })
  }

  // ── Totals ───────────────────────────────────────────────────────────────────────────────────────────────────
  const groupsOut = [...out.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => { r.fuel_kwh = sum(r.fuel_w) / 1000; if (r.latent_fuel_w) r.latent_fuel_kwh = sum(r.latent_fuel_w) / 1000; return r })
  const by_fuel = Object.fromEntries(FUELS.map((f) => [f, 0])) as Record<Fuel, number>
  const lines = new Map<string, EndUseLine>()
  const add = (end_use: EndUse, fuel: Fuel, kwh: number) => {
    const k = `${end_use}|${fuel}`
    const l = lines.get(k) ?? { end_use, fuel, kwh: 0 }
    l.kwh += kwh
    lines.set(k, l)
    by_fuel[fuel] += kwh
  }
  const electricity_w = new Float64Array(H)
  for (const r of groupsOut) {
    // Brief 135 (M6): the latent part of a group's fuel on its own end-use line; the rest on the group's service.
    const lf = r.latent_fuel_kwh ?? 0
    add(r.service, r.fuel, r.fuel_kwh - lf)
    if (r.latent_fuel_kwh != null) add(latentEndUse(r.service), r.fuel, lf)
    if (r.fuel === 'electricity') for (let h = 0; h < H; h++) electricity_w[h] += r.fuel_w[h]
  }
  for (const u of ungrouped) {
    add(u.end_use, 'electricity', u.kwh)
    for (let h = 0; h < H; h++) electricity_w[h] += u.w[h]
  }
  for (const l of losses) {
    add(l.end_use, l.fuel, l.fuel_kwh)
    if (l.fuel === 'electricity') for (let h = 0; h < H; h++) electricity_w[h] += l.fuel_w[h]
  }
  const end_uses = [...lines.values()].sort((a, b) => END_USES.indexOf(a.end_use) - END_USES.indexOf(b.end_use) || FUELS.indexOf(a.fuel) - FUELS.indexOf(b.fuel))
  return {
    ok: true,
    systems: {
      groups: groupsOut, ungrouped, end_uses, by_fuel, electricity_w, dhw: dhwInfo, water_heaters, zone_demand, floor_m2, not_modelled, pumps, other_loads, lighting_controls, losses, fans: fanRun.fans, curves,
    },
  }
}
