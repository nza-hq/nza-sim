/**
 * Sim2 geometry prototype: the plan as the editor holds it, and the sums on it (no screen, no React).
 *
 * A plan is one floor: one or more blocks (each a separate outline, drawn with decodED's drawing core; blocks that
 * touch are joined into one), filled with rooms (decodED's room editor and zone cut), and window sets on the blocks'
 * outside walls. Rooms always cover the floor exactly, wall to wall, with no
 * gaps and no overlaps (partitions have no thickness here). Each room sits in one zone; a zone is what the model
 * document calls a zone, and carries what is assigned to it (its use, its heating and its cooling system).
 * Everything is in local metres, x east, y north, north up (orientation 0).
 *
 * A "wall run" is one side of a block; runs are numbered through the blocks in order (block 0's sides, then block 1's). Windows belong to a run and are
 * placed along it by distance from its start, so cutting the floor into rooms never moves or loses a window; when the
 * model document is written, each zone's stretch of the run takes the windows whose middles fall on it.
 */
import { area, ccw, type XY } from './ported/zones'
import type { PlanEnergy } from './energy'
import type { PlanCurve, PlanDimming, PlanInterzone, PlanObstructions, PlanPipe, PlanStoreLoss, SpaceDaylight, SpaceMoisture } from './capabilities'
import type { RoofPart, RoofRecipe } from './roof'
import type { WallCurve } from './curves'
import { type Profile, profile as libProfile, profilesFor as libProfilesFor } from '../library/library'

export type { XY }

/** A room: drawn, always inside a block, in exactly one zone. */
export type PlanRoom = {
  id: string
  name: string
  ring: XY[]
  zone: string
  /** Fabric step: this room's roof and ground floor types (absent: the element's first type). */
  roof?: string
  floor?: string
  /** Spaces step: the room's space type (archetype); absent = not given one yet. */
  space?: string
  /** Systems step: the room's system per service (a PlanSystem id); absent = none given yet. */
  systems?: Partial<Record<Service, string>>
  /** Systems step: the room's emitters, how many of each emitter type. */
  emitters?: Array<{ type: string; count: number }>
  /** 19 Nov 2026 (Linzie: "the number of luminaires and the output of each one"): the room's luminaires, how many of
   * each luminaire type. Used when its space type's lighting is counted by luminaires. */
  luminaires?: Array<{ type: string; count: number }>
  /** 3 Dec 2026 (office stress test: a 1960s core at 3.3 m, a 1990s wing at 3.6 m, a 2020s extension at 4.0 m): this
   * room's floor-to-floor height, m. Absent: its floor's height (PlanFloor.height_m), else the building's storey height. */
  height_m?: number
}
/** A zone: a group of rooms that the model treats as one air volume, with what is assigned to it. Null is unset. */
export type PlanZone = { id: string; name: string; use: string | null; heating: string | null; cooling: string | null }
/** The services the Systems step gives rooms. */
export type Service = 'heating' | 'cooling' | 'ventilation' | 'dhw' | 'lighting'
export const SERVICES: ReadonlyArray<{ key: Service; name: string; one: string }> = [
  { key: 'heating', name: 'Heating', one: 'Heating' },
  { key: 'cooling', name: 'Cooling', one: 'Cooling' },
  { key: 'ventilation', name: 'Ventilation', one: 'Ventilation' },
  { key: 'dhw', name: 'Hot water', one: 'Hot water' },
  // Brief 112: the luminaires (their efficacy); the light a space needs (lux) is on its space type.
  { key: 'lighting', name: 'Lighting', one: 'Lighting' },
]
/** The services space types carried before systems were their own step (upgradePlan); never lighting, whose key on
 * a space type is its lighting profile. */
const OLD_SERVICES = SERVICES.filter((s) => s.key !== 'lighting')
/** A system the user has made for a service: a library system template (its fuel and efficiency come from there),
 * and for ventilation the flow and when it runs, typed. Rooms are given one per service. Null: not set. */
export type PlanSystem = {
  id: string
  service: Service
  name: string
  template: string | null
  /** Ventilation flow, typed: l/s per m² of floor for mechanical, air changes per hour for natural. */
  flow?: number | null
  /** When the ventilation runs: 'always_on', or a library ventilation profile's key. */
  schedule?: string | null
  /** Heating: the design flow and return temperatures, °C, its emitters are re-rated at (schema 2.4). */
  design_flow_c?: number | null
  design_return_c?: number | null
  /** Brief 120: heating and cooling, its output, kW (limits the rooms it serves); hot water, the water heater's output. */
  capacity_kw?: number | null
  /** Brief 120: hot water, the store the heater refills, litres (needs the heater's kW). */
  storage_litres?: number | null
  /** Brief 120: heating, a hot water system (PlanSystem id) it heats first. */
  dhw_first?: string | null
  /** Lighting (Brief 112): the luminaires' efficacy, W/m² for each 100 lux. Runs on electricity; no library template. */
  efficacy?: number | null
  /** Brief 114: heating, cooling and hot water, the system's pumps (null or absent: none stated). */
  pumps?: PlanPumps | null
  /** Brief 114: ventilation, how the fans are told to run, and with demand the least share of the flow. */
  runs?: 'continuous' | 'schedule' | 'demand' | null
  demand_min?: number | null
  /** Brief 134: ventilation, the fans stated by pressure and efficiency (in place of the template's SFP) and their curve at part flow.
   * MVHR: `pressure_pa`/`total_efficiency` the supply fan, `extract_*` the extract fan. Extract only: the one fan. */
  fan?: { by?: 'sfp' | 'pressure'; pressure_pa: number | null; total_efficiency: number | null; extract_pressure_pa?: number | null; extract_total_efficiency?: number | null; part_load: 'affinity' | 'energyplus_vav' | 'ashrae_90_1' | null; static_fraction: number | null } | null
  /** Brief 134: ventilation on demand following a CO₂ balance of the people (null or absent: the people's share). */
  demand_co2?: { setpoint_ppm: number | null; outdoor_ppm: number | null; l_s_per_person: number | null } | null
  /** Brief 130: heating or cooling, a heat pump's or chiller's performance curve as typed (capabilities.ts). */
  performance?: PlanCurve | null
  /** Brief 132: hot water, the store's standing loss; heating or hot water, its pipework runs (capabilities.ts). */
  store_loss?: PlanStoreLoss | null
  pipework?: PlanPipe[]
  /** Brief 135: cooling, the coil's leaving (supply) air temperature, °C: it dries the air while cooling. */
  coil_supply_c?: number | null
  /** Brief 137: lighting, dimming to daylight and occupancy sensing (EN 15193-1 F_O, stated). */
  dimming?: PlanDimming | null
  occupancy_fo?: number | null
  /** 3 Dec 2026 (student tower): ventilation, a heat recovery (0 to 1, MVHR only) and specific fan power (W per l/s)
   * typed over the template's; null or absent: the template's. */
  heat_recovery?: number | null
  sfp?: number | null
}
/** Brief 114: a system's pumps as typed; each null is not stated. `default_from`: the source "Use defaults" filled them
 * from, cleared on any edit. `schedule`: a profile key, with runs 'schedule' only. */
export type PlanPumps = {
  basis: 'w' | 'w_per_kw_capacity' | 'w_per_m2' | null
  value: number | null
  speed: 'fixed' | 'variable' | null
  runs: 'continuous' | 'with_demand' | 'schedule' | null
  schedule: string | null
  default_from: string | null
  /** Continuous pumps only: the months of the season, 1–12 (Controls). Null or absent: the months with load. */
  season_months?: number[] | null
}
/** Months as words: a run of months (wrapping the year) as "Oct–Apr", otherwise listed. */
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function monthsText(ms: number[]): string {
  const set = new Set(ms)
  if (set.size === 12) return 'all year'
  if (set.size === 1) return MONTHS[ms[0]! - 1]!
  const start = [...set].find((m) => !set.has(m === 1 ? 12 : m - 1))
  if (start != null) {
    let n = 0, m = start
    while (set.has(m)) { n++; m = m === 12 ? 1 : m + 1 }
    if (n === set.size) return `${MONTHS[start - 1]}–${MONTHS[(start + n - 2) % 12]}`
  }
  return [...set].sort((a, b) => a - b).map((m) => MONTHS[m - 1]).join(', ')
}
export const noPumps = (): PlanPumps => ({ basis: null, value: null, speed: null, runs: null, schedule: null, default_from: null })
/** Brief 114: a building load outside the rooms (a lift, external lighting): its power and when it runs. */
/** Brief 114: who or what controls a system, its fans or its lighting. Recorded, not yet used in the calculation. */
export const CONTROLLERS = [
  { key: 'central_bms', name: 'Central BMS' },
  { key: 'local', name: 'Local controls' },
  { key: 'time_clock', name: 'Time clock' },
  { key: 'manual', name: 'By hand' },
  { key: 'photocell', name: 'Photocell' },
] as const
export type Controller = (typeof CONTROLLERS)[number]['key']
/** A control entry on the plan: `ref` is the plan system's id (ventilation and lighting systems included). */
export type PlanControl = { kind: 'system' | 'ventilation' | 'lighting'; ref: string; controller: Controller | null; note: string | null }
export type OtherLoadInput = { id: string; kind: 'lift' | 'external_lighting' | 'other'; name: string; power_w: number | null; runs: 'continuous' | 'schedule' | 'dusk_to_dawn' | null; schedule: string | null }

/** Emitter kinds (schema 2.4). Wet kinds are fed by the room's heating system and rated (EN 442); VRF indoor units and
 * electric heaters have a fixed output. */
export const EMITTER_KINDS = [
  { key: 'radiator', name: 'Radiator', wet: true },
  { key: 'underfloor', name: 'Underfloor heating', wet: true },
  { key: 'fan_coil', name: 'Fan coil', wet: true },
  { key: 'vrf_indoor', name: 'VRF indoor unit', wet: false },
  { key: 'electric', name: 'Electric heater', wet: false },
  { key: 'other', name: 'Other', wet: true },
] as const
export type EmitterKind = (typeof EMITTER_KINDS)[number]['key']
/** An emitter type the user has made: one unit's rated output and rating, given to rooms with a count. Null: not set. */
/** 19 Nov 2026: a luminaire as fitted: its name and the watts one draws, driver included (null: not stated). */
export type LuminaireType = { id: string; name: string; watts: number | null }
export type EmitterType = {
  id: string
  name: string
  kind: EmitterKind
  rated_output_w: number | null
  radiant_fraction: number | null
  rated_flow_c: number | null
  rated_return_c: number | null
  rated_room_c: number | null
  exponent_n: number | null
  /** Schema 2.7 (Brief 119): false only for a unit that cools and does not heat. Left out: it heats. */
  heats?: boolean
  /** One unit's sensible cooling, W (fan coils, VRF indoor units, other); null or left out: it does not cool. */
  cooling_output_w?: number | null
  /** The catalogue item its rated figures were taken from (thermal/catalogue); the run checks them against it. */
  catalogue?: { catalogue: string; item: string } | null
}
/** Brief 119: the kinds that can cool a room. */
export const coolingKind = (k: EmitterKind) => k === 'fan_coil' || k === 'vrf_indoor' || k === 'other'
export const isWet = (k: EmitterKind) => EMITTER_KINDS.find((x) => x.key === k)!.wet

/** Uses a zone can be given: the zone types today's schedule editor offers (UnifiedScheduleEditor.jsx). */
/** An occupancy choice that is not a library profile: people present every hour ("2 people, all the time"). */
export const ALWAYS = 'always_on'

export const USES: ReadonlyArray<{ key: string; name: string }> = [
  { key: 'bedroom', name: 'Bedroom' },
  { key: 'office', name: 'Office' },
  { key: 'public', name: 'Public' },
  { key: 'retail', name: 'Retail' },
  { key: 'industrial', name: 'Industrial' },
  { key: 'other', name: 'Other' },
]

/** One window: on wall run `wall`, its left edge `t_m` along the run (run a→b, seen from outside). Which room and which
 * wall piece it belongs to is not stored: it is the piece its middle is on. */
export type Win = {
  id: string
  wall: number
  t_m: number
  width_m: number
  height_m: number
  sill_m: number
  /** Shading round the window (frame of fins, overhang and sill), metres out from the wall; 0 = none. */
  shading_m: number
  /** A door (opaque, from the floor) rather than a window. */
  door?: boolean
  /** Only while blocks are being rebuilt: the wall's ends, to find it again. */
  at?: { a: XY; b: XY }
}

/** The fabric elements the Fabric step gives types to. */
/** 'intermediate': the floor between two storeys (stacked floors only, so not in FABRIC_ELEMENTS' defaults). */
export type FabricElement = 'wall' | 'glazing' | 'door' | 'roof' | 'floor' | 'partition' | 'intermediate'
/** A fabric type: a library construction (by key) and, optionally, a U-value the user typed over it (W/m²K). Both
 * null: not set yet, and the model document says so (`unassigned:…`). */
export type FabricType = {
  id: string; element: FabricElement; name: string; construction: string | null; u: number | null
  /** Brief 118: the construction set it came from, until changed by hand. */ template?: string | null
  /** 3 Dec 2026 (glazing only): a g-value the user typed over the construction's (0 to 1); null or absent: the construction's. */
  g?: number | null
  /** Brief 115 (windows only): how the window opens. Null or left out: it does not open. Every figure typed; null not set. */
  opening?: WindowOpening | null
  /** Brief 115 (windows only): a trickle vent in each window's frame. Null or left out: none. */
  trickle?: TrickleVent | null
  /** 3 Dec 2026 (windows only): a blind people close on the inside, closed when the sun on the window is above
   * closes_above_w_per_m2. Null or left out: none. Every figure typed; null not set. */
  blind?: WindowBlind | null
}
/** An interior blind or curtain (thermal/engine/blinds.ts). Typical roller blind: transmittance 0.1, reflectance 0.5. */
export type WindowBlind = { solar_transmittance: number | null; solar_reflectance: number | null; closes_above_w_per_m2: number | null }
export const WINDOW_STYLES = [
  { key: 'side_hung', name: 'Side-hung', angle: true },
  { key: 'top_hung', name: 'Top-hung', angle: true },
  { key: 'bottom_hung', name: 'Bottom-hung', angle: true },
  { key: 'centre_pivot', name: 'Centre-pivot', angle: true },
  { key: 'sliding', name: 'Sliding', angle: false },
  { key: 'louvre', name: 'Louvre', angle: false },
] as const
export type WindowStyle = (typeof WINDOW_STYLES)[number]['key']
/** The opening part of a window type: its style, the share of the glass that opens, its widest angle (hung and pivot
 * windows) and its discharge coefficient. */
export type WindowOpening = { style: WindowStyle | null; openable_fraction: number | null; opening_angle_deg: number | null; cd: number | null }
/** A trickle vent in every window of the type: its equivalent area (mm², as the maker states it), discharge
 * coefficient, and, for today's fixed air method only, whether air crosses the room or stays on one side. */
export type TrickleVent = { area_mm2: number | null; cd: number | null; flow_mode: 'single_sided' | 'cross' | null }
/** Brief 115: when a space type's windows open (Controls step). One rule for every room of the space type. */
export type WindowRule = {
  rule: 'temperature' | 'timetable' | null
  /** A temperature rule opens above this, °C, when warmer than outside. */
  open_above_c: number | null
  /** How far they open, 0 to 1 of their widest. */
  open_fraction: number | null
  /** The hours they may open (a schedule profile key), or null: any hour. */
  hours: string | null
  /** Who opens them: by hand (manual), local controls or the BMS. */
  controller: Controller | null
  /**
   * Dec 2026 (BB101 school test): open less when it is cold outside, as EnergyPlus's venting opening factor does (the
   * engine's `modulation`, Brief 115): fully at or below `full_open_below_dk` of inside − outside difference, only
   * `min_fraction` of How far at or above `min_open_above_dk`, straight between. Temperature rule only. Null or absent:
   * the same opening whatever the weather.
   */
  modulation?: { full_open_below_dk: number; min_open_above_dk: number; min_fraction: number } | null
  /** Dec 2026: stay shut while it is colder outside than this, °C (temperature rule only). Null or absent: no limit. */
  open_min_outdoor_c?: number | null
}
export const AIR_TERRAINS = [
  { key: 'open', name: 'Open country (flat, few obstructions)' },
  { key: 'suburban', name: 'Suburban (low buildings, trees)' },
  { key: 'urban', name: 'Urban (town centre)' },
  { key: 'city', name: 'City (tall buildings around)' },
] as const
/** A stretch [t0, t1] of run `wall` given fabric type `type` for an element on walls (walls, windows, doors; absent
 * element = wall). Later stretches win where they overlap. */
export type TypeSpan = { wall: number; t0: number; t1: number; type: string; element?: 'wall' | 'glazing' | 'door'; at?: { a: XY; b: XY } }
export const FABRIC_ELEMENTS: ReadonlyArray<{ key: FabricElement; name: string; one: string }> = [
  { key: 'wall', name: 'External walls', one: 'External wall' },
  { key: 'glazing', name: 'Windows', one: 'Windows' },
  { key: 'door', name: 'Doors', one: 'Doors' },
  { key: 'roof', name: 'Roof', one: 'Roof' },
  { key: 'floor', name: 'Ground floor', one: 'Ground floor' },
  { key: 'partition', name: 'Walls between zones', one: 'Wall between zones' },
]
/** One type per element to start with, nothing chosen. */
export const defaultFabric = (): FabricType[] => FABRIC_ELEMENTS.map((e) => ({ id: `f_${e.key}`, element: e.key, name: e.one, construction: null, u: null }))

/** A space type (archetype): what a kind of room is used for, and its comfort band. Rooms are given one; every value
 * is a library key, a typed number, or null (not set). Its systems are given separately (Systems step). */
// ─── Brief 124: finishes on a room's floor and ceiling ───────────────────────────────────────────────────────────────
export type FloorFinish = 'carpet' | 'hard'
export type CeilingFinish = 'suspended' | 'exposed'
/** The library finishes (Brief 124 D3); a hard floor and an exposed soffit add no layer. */
export const FINISH_KEY: Record<FloorFinish | CeilingFinish, string | null> = { carpet: 'finish_carpet', hard: null, suspended: 'finish_suspended_ceiling', exposed: null }
export const FINISH_NAME: Record<FloorFinish | CeilingFinish, string> = { carpet: 'Carpet', hard: 'Hard floor', suspended: 'Suspended ceiling', exposed: 'Exposed soffit' }
/** Brief 124 D4: offices, meeting rooms, classrooms and hotel bedrooms are carpeted with a suspended ceiling; anything
 * else (halls, kitchens, WCs, plant, stores and the rest) has a hard floor and an exposed ceiling. Read from the space
 * type's "Used for" choice, its name and its use. */
const CARPETED = /office|meeting|class|teaching|bedroom/i
export function finishesOf(sp: Pick<SpaceType, 'name' | 'use' | 'borrowed' | 'floor_finish' | 'ceiling'> | undefined): { floor: FloorFinish; ceiling: CeilingFinish; floor_typical: boolean; ceiling_typical: boolean } {
  const typical = !!sp && CARPETED.test(`${sp.borrowed ?? ''} ${sp.name} ${sp.use ?? ''}`)
  return {
    floor: sp?.floor_finish ?? (typical ? 'carpet' : 'hard'),
    ceiling: sp?.ceiling ?? (typical ? 'suspended' : 'exposed'),
    floor_typical: sp?.floor_finish == null,
    ceiling_typical: sp?.ceiling == null,
  }
}

export const FRESH_AIR_BASES = [
  { key: 'per_person', name: 'l/s per person' },
  { key: 'per_m2', name: 'l/s per m² of floor' },
  { key: 'per_person_and_m2', name: 'l/s per person plus l/s per m²' },
  { key: 'per_room', name: 'l/s for each room (fixed)' },
  { key: 'ach', name: 'Air changes an hour' },
] as const
export const LIGHTING_BY = [
  { key: 'lux', name: 'Light needed × the luminaires\' efficacy' },
  { key: 'w_per_m2', name: 'W/m² stated' },
  { key: 'luminaires', name: 'Luminaires counted in each room' },
] as const
export type LightingBy = (typeof LIGHTING_BY)[number]['key']
/** A space type's lighting method, as stated or as before 19 Nov (lux when stated, else a W/m²). */
export const lightingBy = (sp: Pick<SpaceType, 'lighting_by' | 'lux'>): LightingBy => sp.lighting_by ?? (sp.lux != null ? 'lux' : 'w_per_m2')
/** A room's luminaires: each type with its count and watts, the total W (null if any type's watts are not stated). */
export function roomLuminaires(plan: Pick<Plan, 'luminaire_types'>, room: Pick<PlanRoom, 'luminaires'>): { items: Array<{ type: LuminaireType; count: number }>; watts: number | null } {
  const items = (room.luminaires ?? []).flatMap((l) => { const t = plan.luminaire_types?.find((x) => x.id === l.type); return t && l.count > 0 ? [{ type: t, count: l.count }] : [] })
  const watts = items.some((i) => i.type.watts == null) ? null : items.reduce((w, i) => w + i.count * (i.type.watts as number), 0)
  return { items, watts }
}
export type FreshAirBasis = (typeof FRESH_AIR_BASES)[number]['key']
export type SpaceType = {
  id: string
  name: string
  /** The zone use written to the model (USES). */
  use: string | null
  occupancy: string | null
  /** People per m² of floor, typed: the library's occupancy profiles are shapes only, with no density. */
  people_per_m2?: number | null
  /** How people are counted: per m² of floor (people_per_m2, the default) or per room (people_per_room). */
  people_basis?: 'per_m2' | 'per_room' | null
  people_per_room?: number | null
  /** The "Used for" choice the values were borrowed from (borrow.ts), shown; changing a value afterwards is fine. */
  borrowed?: string | null
  /** Typed gains (W): the library has none. Null or absent: not stated, and the document says nothing. */
  occupancy_rate?: number | null
  sensible_w_per_person?: number | null
  /** Brief 112: the light the space needs, lux (demand). Its W/m² comes from the lighting system's efficacy. */
  lux?: number | null
  /** 19 Nov 2026: how the lighting power is stated: the lux needed × the luminaires' efficacy, a W/m² stated directly,
   * or the luminaires counted in each room (their watts added up). Null or absent: lux when stated, else the W/m². */
  lighting_by?: LightingBy | null
  /** A lighting W/m² stated directly, used only while no lux is stated ("stated, not from lux"). */
  lighting_w_per_m2?: number | null
  /** 19 Nov 2026 (Linzie: "can we set it to L/s/m² or L/s per person ... fixed?"): the fresh air the space needs, as
   * demand (the ventilation system keeps its kind, fans, heat recovery and hours). How it is counted, and the figure(s)
   * for that basis: l/s per person (the space type's people at full occupancy), l/s per m² of floor, both added
   * (EN 16798-1's way), l/s for each room, or air changes an hour. Null or absent: not stated here, and the ventilation
   * system's own flow is used (plans before 19 Nov). */
  fresh_air_basis?: FreshAirBasis | null
  fresh_air_l_s_person?: number | null
  fresh_air_l_s_m2?: number | null
  fresh_air_l_s_room?: number | null
  fresh_air_ach?: number | null
  /** Brief 112: hot water used, litres a day per person or per m² of floor (demand); the heater is on Systems. */
  hot_water_basis?: 'per_person' | 'per_m2' | null
  hot_water_litres?: number | null
  equipment_w_per_m2?: number | null
  equipment_baseload_w_per_m2?: number | null
  /** Brief 124 (Linzie 17 Nov 16:35): the floor finish and the ceiling, typed. Null or absent: typical for the space
   * (finishesOf), so every room always has both. */
  floor_finish?: FloorFinish | null
  ceiling?: CeilingFinish | null
  /** Comfort band the systems hold, °C, typed. */
  heat_c?: number | null
  cool_c?: number | null
  /** Brief 114 (edited on Controls): the heating hours (a schedule profile's key, or today's heating setpoint profile
   * read as its hours at its highest temperature; null or 'always_on': every hour) and
   * the temperature outside them, °C (null: off outside them). */
  heat_hours?: string | null
  setback_c?: number | null
  /** Brief 121 (edited on Controls): the heating / cooling setpoint follows this temperature profile (°C each hour)
   * instead of one figure. heat_c / cool_c are then written as its highest / lowest value; the profile carries any
   * setback, so setback_c is not used. Null or left out: one figure. */
  heat_profile?: string | null
  cool_profile?: string | null
  /** Brief 115 (edited on Controls): when this space type's opening windows open. Null or left out: not stated. */
  windows?: WindowRule | null
  /** How the gains enter the zone (schema 2.3 profile fields), visible and editable on the space type. A new space
   * type starts from today's engine values (TODAY in thermal/schema/upgrade.ts). */
  radiant_fraction?: number | null
  light_area_share?: number | null
  light_gain_fraction?: number | null
  light_relationship?: string | null
  daylight_factor?: number | null
  equip_area_share?: number | null
  equip_gain_fraction?: number | null
  equip_relationship?: string | null
  standby_factor?: number | null
  lighting: string | null
  equipment: string | null
  /** Brief 135: the rooms' moisture: people's activity, other sources, humidity limits (demand; capabilities.ts). */
  moisture?: SpaceMoisture | null
  /** Brief 137: the rooms' daylight: reflectances, glass, working plane (with the drawing's window wall; capabilities.ts). */
  daylight?: SpaceDaylight | null
}

/** Air leakage (q50, m³/h·m² at 50 Pa, every zone), thermal bridging (ISO 14683 default junctions × multiplier) and
 * site exposure. */
export type BuildingInputs = {
  q50: number | null; tb_multiplier: number | null; exposure: 'sheltered' | 'normal' | 'exposed' | null
  /** Brief 117/120: the design heat loss's outdoor temperature: stated °C, or the weather file's coldest 0.4 % / 1 %. */
  design_outdoor?: number | 'heating_99_6' | 'heating_99' | null
  /** Brief 117: warm-up allowance after a setback, W/m² (null: none), and the wind for permanent vents, m/s. */
  warm_up_w_per_m2?: number | null
  vent_wind_m_s?: number | null
  /** Brief 115: how air leakage and openings are worked out. Left out: 'today' (a plan saved before 115). */
  air_method?: 'today' | 'weather_driven'
  /** Weather-driven only: the cracks' flow exponent n, and whether single-sided rooms take EN 16798-7's wind term. */
  air_exponent?: number | null
  single_sided_turbulence?: boolean | null
  /** Weather-driven only: the terrain around the site (the wind's profile with height). */
  terrain?: 'open' | 'suburban' | 'urban' | 'city' | null
  /** Brief 133: ISO 13370 heat loss to the ground with this soil (ISO 13370 Table 7); left out or null: today's (the weather file's average). */
  ground_soil?: 'clay_silt' | 'sand_gravel' | 'rock' | null
  /** Brief 133: the ground floor's exposed perimeter, m, where the drawing cannot say (a party wall); null: from the drawing. */
  ground_perimeter_m?: number | null
}
/** Hot water, for the whole building (the schema's service-level fields): stored, tap and cold-supply temperatures,
 * daily demand per person or per m² of floor, a circulation pump, and when it is used (shown as 'flat' until changed). Typed; null is not stated. */
export type DhwInputs = { storage_c: number | null; tap_c: number | null; cold_c: number | null; basis: 'per_person' | 'per_m2' | null; litres: number | null; pump_w: number | null; /** Brief 129: or a hot water profile's key. */ shape?: 'flat' | 'follow_occupancy' | (string & {}) | null }
export const noDhw = (): DhwInputs => ({ storage_c: null, tap_c: null, cold_c: null, basis: null, litres: null, pump_w: null, shape: 'flat' })
export const noBuildingInputs = (): BuildingInputs => ({ q50: null, tb_multiplier: null, exposure: null })

/** Brief 118 P5: a project's own profile, made by editing one (Profiles step, today's schedule editor). A library
 * profile is never changed: editing one makes this copy, and the project's space types and systems move to it.
 * Same shape as a library profile's (hourly fractions by day type, monthly multipliers). */
/** The kinds a profile can be (Linzie, 17 Nov 00:31: setpoints and window opening are profiles too, IES-style).
 * 'ventilation' is shown as Availability: on/off hours for ventilation, pumps and windows. Setpoints are °C. */
export const PROFILE_TYPES = ['occupancy', 'lighting', 'equipment', 'dhw', 'heating_setpoint', 'cooling_setpoint', 'window_opening', 'ventilation'] as const
export type ProfileType = (typeof PROFILE_TYPES)[number]
export const isTemperature = (t: string | null | undefined) => t === 'heating_setpoint' || t === 'cooling_setpoint'
/** A temperature profile's in-use and lowest values, °C, over every hour of every day type. */
export const tempRange = (d: { weekday: number[]; saturday: number[]; sunday: number[] }) => {
  const all = [...d.weekday, ...d.saturday, ...d.sunday]
  return { hi: Math.max(...all), lo: Math.min(...all) }
}
/** A new profile of the project's own: every hour at one value the person states (a fraction, or °C). */
export function newOwnProfile(plan: Pick<Plan, 'own_profiles' | 'profiles'>, t: ProfileType, name: string, value: number): { key: string; own: OwnProfile } {
  const owns = plan.own_profiles ?? []
  let n = owns.length + 1
  while (owns.some((x) => x.key === `own_${n}`)) n++
  const day = () => Array(24).fill(value) as number[]
  return { key: `own_${n}`, own: { key: `own_${n}`, name, schedule_type: t, from: null, day_types: { weekday: day(), saturday: day(), sunday: day() }, monthly_multipliers: null } }
}
export type OwnProfile = {
  key: string
  name: string
  schedule_type: ProfileType
  /** The library profile it was copied from, or null. */
  from: string | null
  day_types: { weekday: number[]; saturday: number[]; sunday: number[] }
  monthly_multipliers: number[] | null
}
/** A profile by key: the project's own first, then the library's. Own profiles carry no body hash (not library items). */
export function profileOf(plan: Pick<Plan, 'own_profiles'>, key: string | null | undefined): (Omit<Profile, 'body_hash'> & { body_hash?: string; own?: true }) | undefined {
  if (!key) return undefined
  const o = plan.own_profiles?.find((x) => x.key === key)
  return o ? { key: o.key, name: o.name, schedule_type: o.schedule_type, building_type: null, zone_type: null, day_types: o.day_types, monthly_multipliers: o.monthly_multipliers, own: true } : libProfile(key)
}
/** A kind's profiles: the project's own, then the library's. */
export const profilesOfKind = (plan: Pick<Plan, 'own_profiles'>, t: OwnProfile['schedule_type']) => [...(plan.own_profiles ?? []).filter((x) => x.schedule_type === t).map((x) => profileOf(plan, x.key)!), ...libProfilesFor(t)]

/** Brief 136: the document's `obstructions`, as the plan holds them (each may keep how it was placed; capabilities.ts). */
export type ObstructionsInput = PlanObstructions

export type Plan = {
  /** Separate outlines, each anticlockwise. Blocks never touch or overlap (touching ones are joined). */
  blocks: XY[][]
  rooms: PlanRoom[]
  zones: PlanZone[]
  systems: PlanSystem[]
  storey_height_m: number
  windows: Win[]
  fabric_types: FabricType[]
  /** Brief 118: the construction set last given to the whole building (shown on the left). */
  fabric_set?: string | null
  /** Brief 118: the building use last given to the whole building (Hotel, Office, Shop). */
  building_use?: string | null
  wall_spans: TypeSpan[]
  spaces: SpaceType[]
  /** The project's profiles (Brief 110b, Profiles step): library profile keys chosen for this project. Profiles a
   * space type or system points at are the project's too, listed or not. Not part of the document: only a profile
   * something uses reaches the engine. */
  profiles?: string[]
  /** Brief 114: lifts, external lighting and other loads outside the rooms (Systems, Other loads). */
  other_loads?: OtherLoadInput[]
  /** Brief 114: the Controls step's record of who controls each system (recorded, not yet used in the calculation). */
  controls?: PlanControl[]
  /** Brief 131: carbon factors, tariffs and PV arrays (Systems, Carbon, cost, PV), as typed (geometry/energy.ts). */
  energy?: PlanEnergy
  /**
   * Brief 136: what shades the building (neighbouring blocks, trees, its own wings), in plan metres (x east, y north);
   * carried to the document as `obstructions` (thermal/schema/model.ts Obstructions); edited on Site.
   */
  obstructions?: ObstructionsInput
  /** Brief 138: doors, grilles, open links and transfers between rooms (Shape, Rooms), written as `interzone_air`. */
  between_rooms?: PlanInterzone[]
  /** The project's own profiles (edited copies; see OwnProfile). */
  own_profiles?: OwnProfile[]
  /** Whole-building fabric inputs, typed (null: not stated). */
  building?: BuildingInputs
  /** Emitter types (Systems step), given to rooms with a count. */
  emitter_types?: EmitterType[]
  /** 19 Nov 2026: luminaire types (Systems, Luminaires), given to rooms with a count. */
  luminaire_types?: LuminaireType[]
  /** Hot water for the whole building, typed (Systems step). */
  dhw?: DhwInputs
  /** Brief 123: the roof's shape, applied to each block (absent: flat, as before). */
  roof?: RoofRecipe
  /** 17 Nov 2026: parts of a block's roof, each a rectangle with its own shape (a wing's own roof); a block with parts
   * takes its roof from them, any other block from `roof` (roof.ts, roofPieces). */
  roof_parts?: RoofPart[]
  /** 18 Nov 2026: runs of a block's sides the 3D view draws as one smooth curved wall (drawing only; the model keeps
   * the facets). See curves.ts. */
  curves?: WallCurve[]
  /** 18 Nov 2026 (RWGC clubhouse, Linzie: "add stacked floors"): every floor of a building with more than one, ground
   * first, each its own outline, rooms and windows (stacked one storey height apart). The floor being edited is the
   * one in `blocks`, `rooms`, `windows` and `wall_spans` above (its entry here is stale until the next switch), so
   * every step works on one floor as before. Absent: one floor. See floorsOf / onFloor. */
  floors?: PlanFloor[]
  /** The floor being edited (index into `floors`, 0 = ground). */
  active_floor?: number
  /** 19 Nov 2026 (Linzie: Site is "site exposure, terrain, weather, and some metadata about the project"): the
   * project's details, said on Project. Words only; nothing is worked out from them. */
  project_info?: ProjectInfo
  /** Next numbers, so names and ids are never reused within a plan. */
  next: { room: number; zone: number; system: number }
}
export type ProjectInfo = { reference?: string; client?: string; address?: string; building_type?: string; notes?: string }

/** One floor of a building with more than one (Plan.floors). Rooms, zones and windows keep ids unique over the whole
 * building; a zone's rooms are all on one floor. */
export type PlanFloor = {
  name: string; blocks: XY[][]; rooms: PlanRoom[]; windows: Win[]; wall_spans: TypeSpan[]; roof?: RoofRecipe; roof_parts?: RoofPart[]; curves?: WallCurve[]
  /** 3 Dec 2026: this floor's floor-to-floor height, m (a tall ground floor, a plant floor). Absent: the building's storey height. */
  height_m?: number
}
/** 3 Dec 2026: a room's floor-to-floor height: its own, else its floor's (the plan being edited carries its floor's
 * height as `storey_height_m` while it is built, see toDocument), else the building's storey height. */
export const roomHeight = (plan: Pick<Plan, 'storey_height_m'>, r: Pick<PlanRoom, 'height_m'>) => (r.height_m != null && r.height_m > 0 ? r.height_m : plan.storey_height_m)
/** The tallest room on the floor being edited (windows and doors are checked against it; each zone's own walls against
 * its own height when the document is built). */
export const tallestRoom = (plan: Pick<Plan, 'storey_height_m' | 'rooms' | 'floors' | 'active_floor'>) => {
  const fh = plan.floors?.[plan.active_floor ?? 0]?.height_m
  const base = fh != null && fh > 0 ? fh : plan.storey_height_m
  return Math.max(base, ...plan.rooms.map((r) => roomHeight({ storey_height_m: base }, r)))
}
/** Each floor's floor-to-floor height (its own, else the building's storey height), ground first. */
export const floorHeights = (plan: Plan): number[] => floorsOf(plan).map((f) => (f.height_m != null && f.height_m > 0 ? f.height_m : plan.storey_height_m))

/** Every floor, ground first, the one being edited as it is now. A plan with no `floors` is one floor. */
export function floorsOf(plan: Plan): PlanFloor[] {
  const was = plan.floors?.[plan.active_floor ?? 0]
  const here: PlanFloor = { name: was?.name ?? 'Ground floor', ...(was?.height_m != null ? { height_m: was.height_m } : {}), blocks: plan.blocks, rooms: plan.rooms, windows: plan.windows, wall_spans: plan.wall_spans, ...(plan.roof ? { roof: plan.roof } : {}), ...(plan.roof_parts ? { roof_parts: plan.roof_parts } : {}), ...(plan.curves ? { curves: plan.curves } : {}) }
  if (!plan.floors?.length) return [here]
  return plan.floors.map((f, i) => (i === (plan.active_floor ?? 0) ? here : f))
}
/** Every room on every floor. */
export const allRooms = (plan: Plan): PlanRoom[] => floorsOf(plan).flatMap((f) => f.rooms)
/** The plan with floor i being edited (a floor past the top is added, empty). */
export function onFloor(plan: Plan, i: number): Plan {
  const fs = floorsOf(plan)
  while (fs.length <= i) fs.push({ name: FLOOR_NAMES[fs.length] ?? `Floor ${fs.length}`, blocks: [], rooms: [], windows: [], wall_spans: [] })
  const f = fs[i]!
  const { roof_parts: _rp, roof: _r, curves: _c, ...rest } = plan
  return { ...rest, floors: fs, active_floor: i, blocks: f.blocks, rooms: f.rooms, windows: f.windows, wall_spans: f.wall_spans, ...(f.roof ? { roof: f.roof } : {}), ...(f.roof_parts ? { roof_parts: f.roof_parts } : {}), ...(f.curves ? { curves: f.curves } : {}) }
}
/** 19 Nov 2026 (Linzie: "Adding a floor, I think we need to be careful, or I need to be able to delete it"): the plan
 * without floor i (not the ground floor). Floors above it move down one storey and keep their names in order; its
 * rooms, and the zones only they used, go with it. The floor below is then the one being edited. One floor left: the
 * plan is a one-floor plan again. */
export function removeFloor(plan: Plan, i: number): Plan {
  const fs = floorsOf(plan)
  if (i <= 0 || i >= fs.length) return plan
  const gone = new Set(fs[i]!.rooms.map((r) => r.zone))
  // A floor still called by its place (First floor, …) is renamed for its new place; a name someone gave it stays.
  const kept = fs.map((f, j) => ({ f, j })).filter(({ j }) => j !== i).map(({ f, j }, k) => ({ ...f, name: f.name === (FLOOR_NAMES[j] ?? `Floor ${j}`) ? (FLOOR_NAMES[k] ?? `Floor ${k}`) : f.name }))
  for (const f of kept) for (const r of f.rooms) gone.delete(r.zone)
  const f = kept[i - 1]!
  const { roof: _r, roof_parts: _rp, curves: _c, floors: _f, active_floor: _a, ...rest } = plan
  const on: Plan = { ...rest, zones: plan.zones.filter((z) => !gone.has(z.id)), blocks: f.blocks, rooms: f.rooms, windows: f.windows, wall_spans: f.wall_spans, ...(f.roof ? { roof: f.roof } : {}), ...(f.roof_parts ? { roof_parts: f.roof_parts } : {}), ...(f.curves ? { curves: f.curves } : {}) }
  return kept.length > 1 ? { ...on, floors: kept, active_floor: i - 1 } : on
}
export const FLOOR_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor', 'Fourth floor', 'Fifth floor']

/** A plan saved before systems were their own step (15 Nov 2026) kept them on its space types: each space type's
 * systems become system types, given to the rooms of that space type. Anything else passes through. */
export function upgradePlan(p: Plan): Plan {
  type Old = SpaceType & Partial<Record<Service, string | null>> & { vent_flow?: number | null; vent_schedule?: string | null }
  const olds = p.spaces as Old[]
  const plan: Plan = { ...emptyPlan(), ...p, systems: (p.systems ?? []).filter((x) => 'template' in x) }
  if (!olds.some((sp) => OLD_SERVICES.some((s) => s.key in sp))) return hotWaterOnSpaces(plan)
  const systems = [...plan.systems]
  const made = new Map<string, string>()
  for (const sp of olds) {
    for (const s of OLD_SERVICES) {
      const t = sp[s.key as Exclude<Service, 'lighting'>]
      if (!t) continue
      const flow = s.key === 'ventilation' ? sp.vent_flow ?? null : undefined
      const schedule = s.key === 'ventilation' ? sp.vent_schedule ?? null : undefined
      const sig = `${s.key}|${t}|${flow}|${schedule}`
      if (made.has(`${sp.id}|${s.key}`)) continue
      let id = [...made.entries()].find(([k]) => k.startsWith('sig:') && k.slice(4) === sig)?.[1]
      if (!id) {
        id = `y${systems.length + 1}`
        systems.push({ id, service: s.key, name: `${s.one} · ${sp.name}`, template: t, ...(s.key === 'ventilation' ? { flow, schedule } : {}) })
        made.set(`sig:${sig}`, id)
      }
      made.set(`${sp.id}|${s.key}`, id)
    }
  }
  const spaces = olds.map(({ heating: _h, cooling: _c, ventilation: _v, dhw: _d, vent_flow: _f, vent_schedule: _s, ...rest }) => rest as SpaceType)
  const rooms = plan.rooms.map((r) => {
    if (!r.space) return r
    const sys: Partial<Record<Service, string>> = { ...r.systems }
    for (const s of OLD_SERVICES) {
      const id = made.get(`${r.space}|${s.key}`)
      if (id && !sys[s.key]) sys[s.key] = id
    }
    return Object.keys(sys).length ? { ...r, systems: sys } : r
  })
  return hotWaterOnSpaces({ ...plan, spaces, rooms, systems })
}

/** Brief 112: a plan saved with one building-wide daily hot water use gives it to every space type that states none,
 * and the building keeps only the heater's temperatures, pump and load shape. */
export function hotWaterOnSpaces(plan: Plan): Plan {
  const hw = plan.dhw
  if (!hw || (hw.basis == null && hw.litres == null)) return plan
  const spaces = plan.spaces.map((sp) => (sp.hot_water_basis != null || sp.hot_water_litres != null ? sp : { ...sp, hot_water_basis: hw.basis, hot_water_litres: hw.litres }))
  return { ...plan, spaces, dhw: { ...hw, basis: null, litres: null } }
}

/** A new model in the workspace: empty, with weather-driven air (Linzie, 16 Nov 08:34: new models default to it; a
 * plan saved before keeps today's). Its exponent (0.67) and the one-sided wind term (on) are the method's usual
 * values, shown and editable on Fabric, Air leakage; the terrain stays unset. */
export const newPlan = (): Plan => ({ ...emptyPlan(), building: { ...noBuildingInputs(), air_method: 'weather_driven', air_exponent: 0.67, single_sided_turbulence: true } })
export const emptyPlan = (): Plan => ({ blocks: [], rooms: [], zones: [], systems: [], storey_height_m: 3, windows: [], fabric_types: defaultFabric(), wall_spans: [], spaces: [], building: noBuildingInputs(), next: { room: 1, zone: 1, system: 1 } })

/** A new zone with nothing assigned. */
export const blankZone = (n: number): PlanZone => ({ id: `z${n}`, name: `Zone ${n}`, use: null, heating: null, cooling: null })

export const dist = (a: XY, b: XY) => Math.hypot(b[0] - a[0], b[1] - a[1])
const round = (n: number, dp = 3) => Math.round(n * 10 ** dp) / 10 ** dp

/** A block side: its block, its two ends, length, and the true azimuth of its outward normal (degrees clockwise from
 *  north). `index` runs through every block; `side` is the side within its block. */
export type WallRun = { index: number; block: number; side: number; a: XY; b: XY; length_m: number; azimuth_deg: number }

/** Outward normal azimuth of side a→b of an anticlockwise ring (outside is on the right). */
export function azimuthOf(a: XY, b: XY): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  // Right-hand normal (dy, -dx); azimuth from north (y) clockwise towards east (x).
  const deg = (Math.atan2(dy, -dx) * 180) / Math.PI
  return round(((deg % 360) + 360) % 360, 6) % 360
}

export function wallRuns(blocks: readonly (readonly XY[])[]): WallRun[] {
  const out: WallRun[] = []
  blocks.forEach((ring, bi) => {
    if (ring.length < 3) return
    const r = ccw(ring)
    r.forEach((a, i) => {
      const b = r[(i + 1) % r.length] as XY
      out.push({ index: out.length, block: bi, side: i, a, b, length_m: dist(a, b), azimuth_deg: azimuthOf(a, b) })
    })
  })
  return out
}

/** All the blocks' floor area. */
export const floorArea = (blocks: readonly (readonly XY[])[]) => blocks.reduce((t, b) => t + area(b), 0)

/** Compass label for an azimuth: 16 points for the screen. */
export function compass16(az: number): string {
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
  return pts[Math.round(az / 22.5) % 16] as string
}
/** The schema's four-way facade label (nearest of north, east, south, west). */
export function facade4(az: number): 'north' | 'east' | 'south' | 'west' {
  return (['north', 'east', 'south', 'west'] as const)[Math.round(az / 90) % 4]!
}

// ─── Windows ──────────────────────────────────────────────────────────────────────────────────────

/** One window, checked against its wall: `offset_m` is its left edge along the run. */
export type PlacedWindow = { set: string; wall: number; offset_m: number; width_m: number; height_m: number; sill_m: number; shading_m: number; door: boolean }

/** A stretch of a run: a wall piece, or a whole wall. */
export type Span = { run: number; t0: number; t1: number }

export type Layout = { windows: PlacedWindow[]; gap_m: number } | { why: string }

/** N windows of one size spaced equally over a span: gap = (L − N·w) / (N + 1). Refuses, in words, when they do not fit. */
export function layoutIn(span: Span, s: { count: number; width_m: number; height_m: number; sill_m: number; shading_m?: number }, storeyHeight: number, id = 'w'): Layout {
  const L = span.t1 - span.t0
  if (!(s.count >= 1) || !Number.isInteger(s.count)) return { why: 'Number of windows must be a whole number, 1 or more' }
  if (!(s.width_m > 0) || !(s.height_m > 0)) return { why: 'Window size must be more than zero' }
  if (s.sill_m < 0) return { why: 'Sill height cannot be below the floor' }
  if ((s.shading_m ?? 0) < 0) return { why: 'Shading depth cannot be less than zero' }
  if (s.sill_m + s.height_m > storeyHeight + 1e-9) return { why: `Sill + window height (${round(s.sill_m + s.height_m, 2)} m) is taller than the storey (${storeyHeight} m)` }
  const total = s.count * s.width_m
  if (total > L + 1e-9) return { why: `${s.count} windows ${round(s.width_m, 2)} m wide need ${round(total, 2)} m; this stretch is ${round(L, 2)} m` }
  const gap = (L - total) / (s.count + 1)
  const windows: PlacedWindow[] = []
  for (let i = 0; i < s.count; i++) {
    windows.push({ set: `${id}${i + 1}`, wall: span.run, offset_m: span.t0 + gap + i * (s.width_m + gap), width_m: s.width_m, height_m: s.height_m, sill_m: s.sill_m, shading_m: s.shading_m ?? 0, door: false })
  }
  return { windows, gap_m: gap }
}

/** Every window, checked: on a wall that exists, inside its length, within the storey. */
export function allWindows(plan: Plan): { windows: PlacedWindow[]; problems: Array<{ set: string; why: string }> } {
  const runs = wallRuns(plan.blocks)
  const windows: PlacedWindow[] = []
  const problems: Array<{ set: string; why: string }> = []
  for (const w of plan.windows) {
    const run = runs[w.wall]
    if (!run) problems.push({ set: w.id, why: 'Its wall is gone' })
    else if (w.t_m < -1e-6 || w.t_m + w.width_m > run.length_m + 1e-6) problems.push({ set: w.id, why: 'It runs off the end of its wall' })
    else if (w.sill_m + w.height_m > tallestRoom(plan) + 1e-9) problems.push({ set: w.id, why: 'It is taller than the storey' })
    else windows.push({ set: w.id, wall: w.wall, offset_m: w.t_m, width_m: w.width_m, height_m: w.height_m, sill_m: w.sill_m, shading_m: w.shading_m, door: !!w.door })
  }
  return { windows, problems }
}

/** A point `t` metres along a run. */
export const along = (run: WallRun, t: number): XY => {
  const f = run.length_m ? t / run.length_m : 0
  return [run.a[0] + (run.b[0] - run.a[0]) * f, run.a[1] + (run.b[1] - run.a[1]) * f]
}

// ─── Rooms (or any pieces of the floor) against the blocks' outside walls ──────────────────────────────────────────────────────────────────

const EPS = 0.05

/** Where `p` sits on a run: distance along it, or null if it is not on the run. */
export function onRun(run: WallRun, p: XY): number | null {
  const dx = run.b[0] - run.a[0]
  const dy = run.b[1] - run.a[1]
  const L = run.length_m
  if (L < 1e-9) return null
  const t = ((p[0] - run.a[0]) * dx + (p[1] - run.a[1]) * dy) / L
  const off = Math.abs((p[0] - run.a[0]) * dy - (p[1] - run.a[1]) * dx) / L
  if (off > EPS || t < -EPS || t > L + EPS) return null
  return Math.max(0, Math.min(L, t))
}

/** A piece's side lying on the footprint: which run, and the stretch [t0, t1] of it (t0 < t1). */
export type PieceWall = { piece: string; side: number; run: number; t0: number; t1: number; length_m: number; azimuth_deg: number }
/** A stretch two pieces share. */
export type PieceShare = { a: string; b: string; length_m: number }
export type Piece = { id: string; ring: XY[] }

export function edgesOf(blocks: readonly (readonly XY[])[], pieces: readonly Piece[]): { walls: PieceWall[]; shares: PieceShare[]; open: Array<{ piece: string; side: number; length_m: number }>; inner: Array<{ zone: string; a: XY; b: XY }> } {
  const runs = wallRuns(blocks)
  const walls: PieceWall[] = []
  const open: Array<{ piece: string; side: number; length_m: number }> = []
  const inner: Array<{ zone: string; a: XY; b: XY }> = []
  for (const z of pieces) {
    const r = ccw(z.ring)
    r.forEach((a, i) => {
      const b = r[(i + 1) % r.length] as XY
      const L = dist(a, b)
      if (L < 1e-6) return
      // The stretches of this side that lie on the outside wall are walls; what is left of it is inside (a side can
      // be both, when a corner in line with it was tidied away).
      const u: XY = [(b[0] - a[0]) / L, (b[1] - a[1]) / L]
      const at = (s: number): XY => [a[0] + u[0] * s, a[1] + u[1] * s]
      const onLine = (p: XY) => Math.abs((p[0] - a[0]) * u[1] - (p[1] - a[1]) * u[0]) < EPS
      const covered: Array<[number, number]> = []
      for (const run of runs) {
        if (!onLine(run.a) || !onLine(run.b)) continue
        const sa = (run.a[0] - a[0]) * u[0] + (run.a[1] - a[1]) * u[1]
        const sb = (run.b[0] - a[0]) * u[0] + (run.b[1] - a[1]) * u[1]
        const s0 = Math.max(0, Math.min(sa, sb))
        const s1 = Math.min(L, Math.max(sa, sb))
        if (s1 - s0 <= EPS) continue
        const ta = onRun(run, at(s0))!
        const tb = onRun(run, at(s1))!
        walls.push({ piece: z.id, side: i, run: run.index, t0: Math.min(ta, tb), t1: Math.max(ta, tb), length_m: s1 - s0, azimuth_deg: run.azimuth_deg })
        covered.push([s0, s1])
      }
      covered.sort((x, y) => x[0] - y[0])
      let s = 0
      for (const [c0, c1] of covered) {
        if (c0 - s > EPS) inner.push({ zone: z.id, a: at(s), b: at(c0) })
        s = Math.max(s, c1)
      }
      if (L - s > EPS) inner.push({ zone: z.id, a: at(s), b })
    })
  }
  // Shared stretches between zones: collinear overlap of their inner sides (a cut line, or part of one).
  const shares = new Map<string, PieceShare>()
  const covered = new Map<number, number>()
  for (let i = 0; i < inner.length; i++) {
    for (let j = i + 1; j < inner.length; j++) {
      const p = inner[i]!
      const q = inner[j]!
      if (p.zone === q.zone) continue
      const L = dist(p.a, p.b)
      const u: XY = [(p.b[0] - p.a[0]) / L, (p.b[1] - p.a[1]) / L]
      const offA = Math.abs((q.a[0] - p.a[0]) * u[1] - (q.a[1] - p.a[1]) * u[0])
      const offB = Math.abs((q.b[0] - p.a[0]) * u[1] - (q.b[1] - p.a[1]) * u[0])
      if (offA > EPS || offB > EPS) continue
      const s0 = (q.a[0] - p.a[0]) * u[0] + (q.a[1] - p.a[1]) * u[1]
      const s1 = (q.b[0] - p.a[0]) * u[0] + (q.b[1] - p.a[1]) * u[1]
      const ov = Math.min(L, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1))
      if (ov <= EPS) continue
      const [x, y] = p.zone < q.zone ? [p.zone, q.zone] : [q.zone, p.zone]
      const k = `${x}|${y}`
      const s = shares.get(k) ?? { a: x, b: y, length_m: 0 }
      s.length_m += ov
      shares.set(k, s)
      covered.set(i, (covered.get(i) ?? 0) + ov)
      covered.set(j, (covered.get(j) ?? 0) + ov)
    }
  }
  inner.forEach((s, i) => {
    const L = dist(s.a, s.b)
    const left = L - (covered.get(i) ?? 0)
    if (left > EPS) open.push({ piece: s.zone, side: i, length_m: left })
  })
  return { walls, shares: [...shares.values()], open, inner }
}

export const ringArea = (r: readonly XY[]) => area(r)

/**
 * 3 Dec 2026 (student tower stress test, Linzie: "different geometry, numbers of storeys"): copies of floor `from`
 * stacked on top of the building, `count` of them, each its outline, rooms, windows and wall types as drawn, so a tower
 * of repeated floors is drawn once. Every copied room is new, in a new zone named after the original with its floor
 * ("Bedroom A1 (Third floor)"), and keeps its roof and floor types, space type, systems, emitters and luminaires.
 * A pitched roof is not copied (a floor under another is flat), its roof parts neither. The plan then edits the top copy.
 */
export function copyFloor(plan: Plan, from: number, count = 1): Plan {
  const fs = floorsOf(plan)
  const src = fs[from]
  if (!src || count < 1) return plan
  let out: Plan = { ...plan, floors: fs, active_floor: plan.active_floor ?? 0 }
  // Past every id in use, whatever `next` says (a plan put together outside the editor may not keep it).
  const top = (xs: string[], pre: string) => xs.reduce((m, id) => { const k = new RegExp(`^${pre}(\\d+)$`).exec(id); return k ? Math.max(m, Number(k[1])) : m }, 0)
  const next = { ...plan.next, room: Math.max(plan.next.room, top(fs.flatMap((f) => f.rooms.map((r) => r.id)), 'r') + 1), zone: Math.max(plan.next.zone, top(plan.zones.map((z) => z.id), 'z') + 1) }
  let wn = 0
  const winIds = new Set(fs.flatMap((f) => f.windows.map((w) => w.id)))
  const newWin = () => { let id: string; do id = `w${++wn}`; while (winIds.has(id)); winIds.add(id); return id }
  const zones = [...plan.zones]
  const floors = [...fs]
  for (let c = 0; c < count; c++) {
    const k = floors.length
    const name = FLOOR_NAMES[k] ?? `Floor ${k}`
    const zoneMap = new Map<string, string>()
    for (const zid of new Set(src.rooms.map((r) => r.zone))) {
      const z = zones.find((x) => x.id === zid) ?? blankZone(next.zone)
      const id = `z${next.zone++}`
      const base = z.name.replace(/ \((Ground|First|Second|Third|Fourth|Fifth) floor\)$| \(Floor \d+\)$/, '')
      zones.push({ ...z, id, name: `${base} (${name})` })
      zoneMap.set(zid, id)
    }
    const rooms = src.rooms.map((r) => ({ ...r, id: `r${next.room++}`, zone: zoneMap.get(r.zone)!, name: r.name.replace(/ \((Ground|First|Second|Third|Fourth|Fifth) floor\)$| \(Floor \d+\)$/, '') }))
    floors.push({ name, blocks: src.blocks.map((b) => b.map((p) => [p[0], p[1]] as XY)), rooms, windows: src.windows.map((w) => ({ ...w, id: newWin() })), wall_spans: src.wall_spans.map((s) => ({ ...s })) })
  }
  out = { ...out, floors, zones, next }
  return onFloor(out, floors.length - 1)
}
