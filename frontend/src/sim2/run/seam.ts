/**
 * Brief 105 Part 4: the run seam. A model document in, either results or the list of what is missing, in plain words.
 *
 *   simulate(doc, { weather, constructions?, level?, fabric_heat_c? }) → { ok: true, results, summary } | { ok: false, missing }
 *
 * Brief 111 Part 1, "Results include": `level` runs a copy of the document with objects removed (Rule 8: removed, never
 * muted). 'fabric': the Building module's envelope alone, every zone heated to `fabric_heat_c` (stated by the caller,
 * never defaulted here), no cooling, no gains, no ventilation entries, no emitters, no systems. 'spaces': the spaces'
 * own setpoints and gains and natural ventilation, without mechanical ventilation, emitters or systems. 'systems'
 * (absent): the document as it is. See `levelDocument`.
 *
 * The document is checked against the schema; an older version is refused, not upgraded (review F1). Then the inputs a run
 * needs and the editor may not have yet are checked together, so the person sees every gap at once:
 *   weather, each construction, the building's thermal bridging, each zone's setpoints and air leakage. A zone with
 *   its control stated and only a heating (or only a cooling) setpoint is heated only (or cooled only).
 * Anything the engine itself still refuses (a gain profile without a density, a ventilation entry without a flow…)
 * comes back the same way, named by its path. Nothing is filled in (CLAUDE.md rules 2 and 3).
 *
 * The run: Engine 2 on REFEREE_OPTIONS (the configuration the EnergyPlus gates were passed on), with internal gains
 * from the document's profiles and the document's ventilation (Parts 2 and 3). It reports demand, heating and
 * cooling, per zone and for the building, the building's breakdown (Rule 9: every term, summed over the zones;
 * heat between zones cancels and is left out) and each zone's own breakdown, heat from the other zones included (Brief 106).
 */
import { capabilityWords } from './capabilityWords'
import { siteTerrain } from '../../thermal/engine/airflow'
import { assessAdaptive, mayToSeptember, type AdaptiveResult, type ComfortCategory } from '../../thermal/engine/comfort'
import { zoneGains } from '../../thermal/engine/gains'
import { rainInputs, skyInfrared } from '../../thermal/engine/outsideConvection'
import { REFEREE_OPTIONS, runModel, UNMET_K, zoneSetpointHours, type RunOptions, type ZoneSetpointHours } from '../../thermal/engine/model'
import { runMonthly, type MonthlyOptions, type MonthlyResults } from '../../thermal/engine/monthly'
import type { ObstructionResults } from '../../thermal/engine/obstructions'
import { zoneEmitters, zoneSizing, type ZoneSizing as EngineZoneSizing } from '../../thermal/engine/emitters'
import { CATALOGUES, checkCatalogueRefs, suggestItem } from '../../thermal/catalogue'
import { DesignError, designHeatLoss, systemRoomsDesignW, type DesignTerm } from '../../thermal/engine/designHeatLoss'
import type { FanResult } from '../../thermal/engine/fans'
import { FUELS, readDocFloorM2, readEntryKwh, readSeasonalCop, readSystemsEui, readSystemsTotalKwh, runSystems, ServedError, type EndUse, type Fuel, type LightingControlResult, type OtherLoadResult, type PumpResult, type WaterHeaterResult } from '../../thermal/engine/systems'
import {
  readBuildingCoolingKwh, readBuildingHeatingKwh, readBuildingHourlyW, readBuildingPeakW, readZoneMinControlC, readZoneMoisture, type BreakdownLine, type ModelResults,
} from '../../thermal/engine/results'
import { COOLING_KINDS, ModelDocument, type Surface } from '../../thermal/schema/model'
type SurfaceKind = Surface['kind']
import { upgradeDocument } from '../../thermal/schema/upgrade'
import { CONSTRUCTIONS, resolveConstructions, type LibraryItem, type Missing } from './library'
import { weatherLabel, type WeatherChoice } from './weather'
import type { Weather } from '../../thermal/engine/types'
import { seriesCatalogue, type SeriesSet } from './series'
import type { SystemsResults } from '../../thermal/engine/systems'
import { hourlyEndUseLines, runEnergyAccounts, type EnergyAccounts } from '../../thermal/engine/accounts'
import type { PvArrayResult } from '../../thermal/engine/pv'

export type { Missing } from './library'

export const RUN_OPTIONS: RunOptions = { ...REFEREE_OPTIONS, internal_gains: 'profiles', ventilation: 'document' }
/**
 * Brief 109 review F3: a zone that is both limited by its emitters and heated to hours is run in quarter hours. At one
 * step an hour the hour's temperature is its end, the warmest point of a limited morning's recovery, and the hours
 * below in use are undercounted (cooled room, mild: −54 h of EnergyPlus's 248 at 1 step, −31 h at 4; the gate is
 * ±50 h). Every other document keeps one step an hour, Brief 104's speed budget.
 */
// Brief 125 (Linzie 17 Nov 23:50, "Follow EnergyPlus's method"): the run's outside film is EnergyPlus's own (DOE-2
// from the wind at each face's height, wet faces in rain), so old fabric at a sheltered site reads as EnergyPlus does.
// RUN_OPTIONS keeps ISO 52016-1's fixed film for the Brief 103/104 referees.
export const QUARTER_HOUR_OPTIONS: RunOptions = {
  ...RUN_OPTIONS, time_step: { steps_per_hour: 4, theta_e_between: 'linear' },
  // Brief 125 (Linzie 17 Nov 23:50) and Brief 126 (Linzie 18 Nov 10:57, "Please fix"): the surfaces and the air as
  // EnergyPlus works them out: DOE-2 outside film, its outside long-wave and sky, TARP inside (ISO 15099 on windows),
  // its Simple Window Model's glass, and outdoor air's own heat capacity.
  surface_physics: { ...RUN_OPTIONS.surface_physics!, outside_convection: 'doe2', inside_convection: 'tarp', outside_longwave: 'energyplus', window: 'energyplus' },
  air_heat_capacity: 'outdoor',
  // Dec 2026: window frames shade by the sun's position each hour (shading.ts), as EnergyPlus does with the same frame.
  shading: 'geometric',
}
export function runOptionsFor(doc: ModelDocument): RunOptions {
  // Linzie 17 Nov 10:27, "Instant, 15 minutes, then Energy+": the monthly estimate is the instant tier (Brief 122), so
  // the run is the accurate tier and every document runs in quarter hours: windows decide every 15 minutes (Brief 115
  // review F1: the office referee passes every gate at 4 steps an hour and fails them at 1), as do heating hours with
  // limited emitters or plant (Brief 109 review F3, Brief 120). Fifty rooms with opening windows take about 11 s in
  // the container (budget about 15 s, Linzie). RUN_OPTIONS (1 step) stays for the referees and speed scripts.
  void doc
  return QUARTER_HOUR_OPTIONS
}

/** Heating and cooling by calendar month, kWh, January first (Brief 109, for the editor's charts). Sums to the year. */
export interface Monthly { heating_kwh: number[]; cooling_kwh: number[] }
/**
 * The breakdown's lines that belong to a surface, grouped by the surface's kind and the term (Brief 109). A regrouping
 * of the same lines, not a second calculation: with the lines that name no surface, they sum to `breakdown` term by term.
 * An interzone floor or ceiling takes its kind from the zone's own side (one zone's floor is the other's ceiling).
 */
export interface SurfaceLine { kind: SurfaceKind; term: BreakdownLine['term']; kwh: number }
/** Compass sector of a window's outward normal (N is 315° to 45°…), or `horizontal` when tilted less than 45°. */
export type Facing = 'N' | 'E' | 'S' | 'W' | 'horizontal'
/** Sun through windows by facing, kWh a year: transmitted into the room, and absorbed in the glass (Brief 109). */
export interface WindowSolar { facing: Facing; transmitted_kwh: number; absorbed_kwh: number }

/**
 * Brief 109 Part 4: a zone heated to hours. Hours are numbered from 1 January 00:00 (0 to 8,759). The morning peak is
 * the largest hour of heating in the first in-use hour of any day (bringing the room back from its setback); the
 * later peak is the largest in any other in-use hour of the same run (review F8: not the peak without the setback,
 * which is the emitter sizing's `peak_w`). Recovery is over the cold mornings: of the days whose first in-use hour
 * starts from below the setpoint, the coldest quarter by the day's mean outdoor temperature. Each morning counts the
 * hours until the control temperature is within UNMET_K of the setpoint (0: within the first hour); a morning that
 * never gets there that day is counted apart.
 */
export interface ZoneHours {
  /** The heating setpoint in use, and the setback outside (null: heating off outside the hours), °C. */
  setpoint_c: number
  setback_c: number | null
  in_use_hours: number
  unmet_in_use_hours: number | null
  min_in_use_c: number | null
  morning_peak: { w: number; hour: number } | null
  later_peak: { w: number; hour: number } | null
  /** True when the zone's emitters limit its heating; false when heating is unlimited (review F2). */
  limited: boolean
  recovery: { mornings: number; median_h: number | null; not_reached: number } | null
}

/** Brief 111: what a run includes. */
export const LEVELS = ['fabric', 'spaces', 'systems'] as const
export type Level = (typeof LEVELS)[number]

/**
 * The run copy for a level (Brief 111 Part 1, Rule 8). Objects outside the level are removed from the copy, never
 * zeroed or switched off; the document itself is not changed.
 * - fabric: gain profiles and every zone's references to them, every ventilation entry (q50 infiltration and permanent
 *   vents are on the zone and its surfaces, and stay), emitters and system groups removed; each zone heated to
 *   `heatC` with no cooling and no setback.
 * - spaces: mechanical ventilation entries (mvhr, mev), emitters and system groups removed; the zones' own setpoints,
 *   people, equipment and natural ventilation stay. Lighting is removed with its profiles and references (Brief 112 P3):
 *   its heat depends on the luminaires (lux × efficacy, or a W/m² stated for them), a Systems object, so it arrives at
 *   'systems'.
 * - systems: the document unchanged.
 */
export function levelDocument(doc: ModelDocument, level: Level, heatC: number | null = null): ModelDocument {
  if (level === 'systems') return doc
  const d = structuredClone(doc)
  d.system_groups = []
  for (const z of d.zones) {
    z.emitters = []
    // Brief 128 (Linzie, "Spaces is demand, Systems is energy"): at + Spaces a ventilation system is gone (Rule 8), but the
    // fresh air its rooms' space types ask for stays, as plain outdoor air at the same flow and hours: no heat recovery,
    // no bypass, no fans. The system's recovery and fans come with it at + Systems.
    z.ventilation = level === 'fabric' ? [] : z.ventilation.flatMap((v) => v.kind === 'natural' ? [v]
      : v.kind === 'mvhr' || v.kind === 'mev' ? [{ ...v, kind: 'natural' as const, label: `${v.label ?? v.id}: fresh air the rooms need, as outdoor air (no system)`, recovery_sensible_pct: null, recovery_latent_pct: null, summer_bypass: null, bypass_above_c: null, bypass_outdoor_min_c: null, sfp_w_per_l_s: null }]
      : [])
    z.profile_refs.lighting = []
  }
  d.profiles = d.profiles.filter((p) => p.kind !== 'lighting')
  // Brief 115 Rule 8: opening windows are Operation; they arrive with their controls at + Systems. Removed, not closed.
  for (const s of d.surfaces) s.openings = s.openings.filter((o) => o.kind !== 'operable')
  d.controls = d.controls.filter((c) => c.target.kind !== 'window')
  // 17 Nov 2026 (example school): the control map names systems; at these levels the systems are gone, so their entries
  // go too (they are recorded only and change no number). Without this, any plan with a control map failed the instant
  // estimate on Project, Shape and Fabric ("no heating, cooling, hot water or other system").
  const kept = new Set(d.zones.flatMap((z) => z.ventilation.map((v) => v.id)))
  d.controls = d.controls.filter((c) => c.target.kind === 'window' || (c.target.kind === 'ventilation' && kept.has(c.target.ref)))
  if (level === 'fabric') {
    if (heatC == null || !Number.isFinite(heatC)) throw new Error('fabric level needs the heating setpoint')
    d.profiles = d.profiles.filter((p) => p.kind === 'schedule')
    for (const z of d.zones) {
      z.profile_refs = { occupancy: null, lighting: [], equipment: [], auxiliary: [] }
      if (z.conditioning === 'unconditioned') continue  // Brief 123: the loft stays unheated at every level
      z.setpoints = { heat_c: heatC, cool_c: null, setback_c: null, hours_ref: null, control_strategy: 'active_setpoint' }
    }
  }
  return ModelDocument.parse(d)
}

export interface Summary {
  engine: ModelResults['engine']
  run_ms: number
  /** Steps the year was run in per hour: 4 from the product (runOptionsFor, Linzie 17 Nov 10:27); a caller's own options may differ. */
  steps_per_hour: number
  /** Brief 139: `label` "weather: <file>" or "weather: <file> morphed by <source, scenario, period>" (weatherLabel). */
  weather: { file_name: string; station: string; sha256: string; label: string }
  /** Brief 125: how the run treated what is not in the model's inputs, in words (shown under its balance). */
  method_notes: string[]
  /** Brief 136: overshading by neighbours, trees and the building's own wings, as the run worked it out; null when none is stated. */
  obstructions: ObstructionResults | null
  building: { floor_m2: number; heating_kwh: number; cooling_kwh: number; peak_heating_w: number; peak_cooling_w: number; monthly: Monthly }
  /** `heated` / `cooled`: false where the zone has no setpoint for it (heated only, or cooled only). */
  zones: {
    id: string; name: string; floor_m2: number; heating_kwh: number; cooling_kwh: number; heated: boolean; cooled: boolean
    /** Brief 123: true for an unheated loft (floats; not in the building's floor area). */
    unconditioned: boolean
    /** The zone's own balance by term, kWh a year (Brief 106 P2, review F3): every term, heat from the other zones included. */
    breakdown: { term: BreakdownLine['term']; kwh: number }[]
    monthly: Monthly
    by_surface: SurfaceLine[]
    window_solar: WindowSolar[]
    /** Brief 109: heated to hours (a schedule and, usually, a setback); null when heated (or not) all year. */
    hours: ZoneHours | null
    /**
     * Brief 120 P3: the zone's hours in use below its heating setpoint (above its cooling setpoint), split into those a
     * system's capacity held it there ("system short") and the rest (its own emitters or units, or warm-up). Null for a
     * service no system with a capacity serves in the zone.
     */
    short: { heating: ShortSplit | null; cooling: ShortSplit | null }
    /**
     * Brief 115 review F4: the zone's air under weather-driven air, read from the run (Rule 11). `leakage` 'q50_over_20':
     * a room with no outside wall keeps today's leakage. Null under the fixed method.
     */
    air: { leakage: 'weather' | 'q50_over_20'; hours_windows_open: number } | null
    /**
     * Brief 135: the room's moisture balance, read from the run (readZoneMoisture, Rule 11), with its method and what it
     * assumes in words. Null when the room states no moisture balance.
     */
    moisture: {
      method: string; people: string | null; coil: string | null; dehumidify: string | null; humidify: string | null
      rh_mean: number; rh_max: number; hours_above_70: number; hours_below_30: number
      latent_cooling_kwh: number; humidification_kwh: number; assumes: string[]
    } | null
  }[]
  /** Brief 120 P3: each heating or cooling system with a capacity, in the document's order (empty: none states one). */
  plants: PlantSummary[]
  /** The building's balance by term, kWh a year: positive is heat into the building. Heating and cooling included. */
  breakdown: { term: BreakdownLine['term']; kwh: number }[]
  /** The building's surface lines by kind (heat between zones left out, as in `breakdown`). */
  by_surface: SurfaceLine[]
  window_solar: WindowSolar[]
  /** The building's hourly heating and cooling, W, 8,760 values; only when the run asks for it (`hourly: true`), else null. */
  hourly: { heating_w: Float64Array; cooling_w: Float64Array } | null
  /**
   * Brief 127: every hourly dataset the run holds (weather, building, systems, rooms), for the results explorer; only
   * when the run asks for it (`series: true`), else null. Gathered from the engine's own arrays (series.ts), never worked out.
   */
  series: SeriesSet | null
  /** Constructions used that are drafts awaiting review (not yet in the library), by display name. */
  drafts: string[]
  /**
   * Overheating by adaptive comfort (Dec 2026, Linzie 3 Dec: "BB101 criteria for a classroom"), from each zone's own
   * operative temperature in this run: CIBSE TM52's three criteria (BB101 2018 takes them for free-running teaching
   * spaces), for each comfort category, under both pass rules. A zone is listed when people are in it at some hour of
   * 1 May to 30 September; occupied hours are those its occupancy profile is above zero. Null at 'fabric' (no people).
   * The figures are comfort.ts's; nothing is worked out in the panel (Rule 11).
   */
  overheating: OverheatingSummary | null
  /** Brief 111: what this run includes, and for 'fabric' the temperature every zone was heated to. */
  level: Level
  fabric_heat_c: number | null
  /**
   * Energy the installed systems use (Brief 107), or what they still need. Demand shows either way. The EUI here is
   * v2's own boundary (Rule 11), read once through readSystemsEui.
   */
  energy:
    | {
        ok: true; eui_kwh_per_m2: number; total_kwh: number
        by_fuel: { fuel: Fuel; kwh: number }[]
        end_uses: { end_use: EndUse; fuel: Fuel; kwh: number }[]
        /**
         * Brief 135: `latent_kwh` the latent heat it also serves (dehumidification or humidification), its own line; null:
         * none. `latent_fuel_kwh` the part of `fuel_kwh` drawn for it, which the end uses show as 'cooling_latent' /
         * 'humidification' (review M6); null: none.
         */
        systems: { id: string; label: string; service: EndUse; fuel: Fuel; efficiency: number | null; served_kwh: number; fuel_kwh: number; latent_kwh: number | null; latent_fuel_kwh: number | null }[]
        /** Inputs stated but not used yet, in words (review F4). */
        not_modelled: string[]
        /** True when no hot water system or hot water use is stated, so hot water is not in the total (review F1). */
        no_hot_water: boolean
        /** Brief 120: each hot water system with its water heater's output stated: its draw against the heater and store. */
        water_heaters: (WaterHeaterResult & { label: string })[]
        /** Brief 114: each system's pumps (rated power and where it came from, how they run, hours, kWh). */
        pumps: (PumpResult & { label: string; kwh: number })[]
        /** Brief 114: lifts, external lighting and other loads outside the rooms. */
        other_loads: (OtherLoadResult & { kwh: number })[]
        /** Brief 137: lighting dimmed to daylight or by occupancy sensing, per zone and profile, with its method label and saving lines. */
        lighting_controls: (LightingControlResult & { zone_name: string })[]
        /**
         * Brief 132: each hot water store and pipe run: its heat lost, the part into a room and the part that room took in
         * place of heating, the fuel its system used to make it (its end-use line), and its method and source in words.
         */
        losses: { label: string; system: string; kind: 'store' | 'pipe'; end_use: EndUse; room: string | null; heat_kwh: number; into_room_kwh: number; useful_kwh: number; fuel_kwh: number; method: string; default_from: string | null }[]
        /** Brief 134: each ventilation entry's fans, with its method label; kWh read through readEntryKwh (Rule 11). */
        fans: (FanResult & { kwh: number })[]
        /**
         * 17 Nov 2026 (load profiles, Linzie's end goal): each end use's energy by fuel hour by hour, W (8,760 values),
         * regrouped from the systems engine's own hourly draws in the same way as `end_uses` (each line sums to its
         * `end_uses` kWh; Rule 9, Rule 11). Not a second calculation.
         */
        hourly: { end_use: EndUse; fuel: Fuel; w: Float64Array }[]
        /**
         * Brief 131: peak demand (always), and solar PV, carbon and running cost when the document states them
         * (`energy`), from the systems engine's own hourly draws (thermal/engine/accounts.ts). Each labelled with its
         * method and the source its inputs name. Null parts: not stated.
         */
        accounts: AccountsSummary
        /**
         * Brief 130: each heat pump or chiller with a performance curve: the seasonal COP (EER) the curve gave (read once,
         * readSeasonalCop), the stated one beside it, its hours, and its method label. Hours short are its plant's own.
         */
        curves: CurveSummary[]
      }
    | { ok: false; missing: Missing[] }
    /** Brief 111: no systems at this level, so no energy. */
    | null
  /**
   * Brief 108 Part 4: each zone that states emitters, their output against the peak it needs, and the standard rating
   * that would cover it. Null when no zone states emitters (heating is not limited anywhere).
   */
  emitters: EmitterSummary | null
  /**
   * Brief 117: the design heat loss of each room at the design outdoor temperature, for sizing (MCS MIS 3005-D Issue 3.0 cl. 5.5.1), and
   * each zone's emitters against it. Null when the document states no design conditions (`building.design`).
   */
  design_heat_loss: DesignSummary | null
}

/** Brief 120 P3: a zone's unmet hours in use, and which side held it there. */
export interface ShortSplit {
  unmet_hours: number
  /** The system held the room and its own emitters (units) were not at their limit: a bigger system would fix these. */
  system_short_hours: number
  /** Both: the system held it and its own emitters (units) were at their limit too. */
  both_short_hours: number
  /** Its own emitters (units) alone, or warm-up: a bigger system would not fix these. */
  own_short_hours: number
}

/**
 * Brief 120 P3: one system's capacity against what its rooms asked of it (the engine's PlantResults, Rule 11), with its
 * name. `min_flow_c`: how far the water fell when short (a boiler feeding radiators in every room it serves), else null.
 * Review F4: the engine's asked-not-given step sum is not an energy and is not shown. Nor are its ask figures (peak and
 * year): a room below its setpoint asks for its whole recovery in one step, so with no emitter limit the peak ask can be
 * many times the design heat loss (editor, 16 Nov: 306 kW against 31.3 kW on Bridgewater). Shown: the hours short at
 * the stated capacity; a year's difference needs two runs.
 */
export interface PlantSummary {
  id: string; label: string; service: 'heating' | 'cooling'
  capacity_kw: number
  /** Hours (in steps, summed) it gave all it had. */
  hours_short: number
  delivered_kwh: number
  /** Hot water it heated first, kWh a year (0 without); the hours its capacity could not cover it, and what the taps did not get, kWh (review F6). */
  hot_water_first_kwh: number
  hot_water_short_hours: number
  hot_water_short_kwh: number
  min_flow_c: number | null
}

/**
 * Brief 120 P3: a heating system with a capacity against its rooms' design heat loss: each heated room's design loss ×
 * the system's share of it, plus the highest hour of hot water it heats first. Over capacity, it cannot hold every room
 * at the design condition.
 */
export interface DesignSystemLine { id: string; label: string; capacity_w: number; rooms_w: number; hot_water_w: number; total_w: number }

/** Brief 117: one room's design heat loss, its lines summed by term (Rule 9: they sum to `total_w`). */
export interface DesignZoneSummary {
  id: string; name: string; floor_m2: number
  /** False for an unheated zone: its lines are shown for the rooms next to it, and it is not in the building total. */
  heated: boolean
  internal_c: number
  internal_source: 'stated' | 'follow_heat_c'
  /** Air changes an hour from infiltration, vents and ventilation, before the 0.5 minimum. */
  ach: number
  terms: { term: DesignTerm; w: number }[]
  total_w: number
  w_per_m2: number
  /**
   * The zone's emitters against its design heat loss, rated with the room at its design temperature: at the systems'
   * flow and return, and at the what-if pair when one is asked for. Null when the zone states no emitters.
   */
  emitters: ZoneSizing | null
  what_if_emitters: ZoneSizing | null
}

export type DesignSummary =
  | {
      ok: true
      outdoor_c: number; outdoor_source: 'stated' | 'heating_99_6' | 'heating_99'; ground_c: number
      warm_up_w_per_m2: number | null; vent_wind_m_s: number | null
      /** The heated zones' sum, W: heat between heated zones cancels in it. */
      building_w: number
      zones: DesignZoneSummary[]
      /** The what-if pair the emitter lines were also rated at, or null. */
      what_if: WhatIf | null
      /** Brief 120 P3: each heating system with a capacity against its rooms' design losses (empty: none states one). */
      systems: DesignSystemLine[]
    }
  | { ok: false; missing: Missing[] }

/**
 * Brief 119 Part 3: what to add from the catalogue the zone's wet emitters were taken from, when the zone is short:
 * the smallest item at their height that adds the rating needed (or the fewest of the largest). Null when the zone is
 * not short, or its wet emitters do not all name items of one catalogue and one height.
 */
export interface CatalogueSuggestion {
  catalogue: string; title: string
  item: string; type: string; height_mm: number; length_mm: number; output_w: number
  count: number
  /** The rating at ΔT 50 still to add, W: the rating needed less the rating there now. */
  extra_rated_w: number
}
/** A zone's emitter sizing (the engine's) with the catalogue's suggestion. */
export type ZoneSizing = EngineZoneSizing & { catalogue: CatalogueSuggestion | null }

/** One zone's emitters: sizing (peak from a run with the emitters unlimited) and how the capped run went. */
export type EmitterZone = ZoneSizing & {
  id: string; name: string
  /**
   * Hours the zone ran more than 0.5 K below its heating setpoint, in the capped run. For a zone heated to hours
   * (`in_use`), only the hours in use count (the engine's `unmet_heating_hours_in_use`; Brief 109 review F6).
   */
  unmet_hours: number | null
  /** The lowest control temperature in the capped run, °C: of the year, or of the hours in use when `in_use`. */
  min_c: number
  /** Brief 109 review F6: true when the zone is heated to hours, so the two lines above are of the hours in use. */
  in_use: boolean
  /** Hours the emitters gave all they could, in the capped run. */
  hours_at_cap: number
}

/**
 * Brief 119: one zone's cooling units against its cooling need: the units' sensible cooling (stated, fixed), the peak
 * from the run with the units unlimited, and how the limited run went.
 */
export interface CoolingZone {
  id: string; name: string
  cap_w: number
  peak_w: number
  shortfall_w: number
  /** Hours more than 0.5 K above the cooling setpoint in the limited run (of the hours in use when `in_use`). */
  unmet_hours: number
  /** The highest control temperature in the limited run, °C: of the year, or of the hours in use when `in_use` (review F4). */
  max_c: number
  in_use: boolean
  hours_at_cap: number
}

export interface EmitterSummary {
  zones: EmitterZone[]
  /** Brief 119: the zones whose units cool (empty when none does). */
  cooling: CoolingZone[]
  /**
   * Review F10: cooled zones with a unit that could cool (fan coil, VRF indoor, other) but states no cooling, and no
   * unit that does: their cooling is not limited (Rule 8: nothing stated, nothing limited), said on the panel.
   */
  cooling_unstated: { id: string; name: string }[]
  /**
   * The same building with every wet heating system's design flow and return temperatures replaced, and nothing else
   * changed (Linzie's case: 70/60 against 50/40). Null when no what-if was asked for.
   */
  what_if:
    | null
    | { ok: true; flow_c: number; return_c: number; heating_kwh: number; zones: EmitterZone[]; energy: Summary['energy'] }
    | { ok: false; flow_c: number; return_c: number; missing: Missing[] }
}

export interface WhatIf { design_flow_c: number; design_return_c: number }

export type SimulateResult =
  | { ok: true; results: ModelResults; summary: Summary }
  | { ok: false; missing: Missing[] }

const WORDS: [RegExp, (m: RegExpMatchArray, doc: ModelDocument | null, message: string) => string][] = [
  [/^zones$/, () => 'Draw the building and put its rooms in at least one zone.'],
  [/^zones\[(\d+)\]\.setpoints\.heat_c$/, (m, d) => `Set the heating setpoint for ${zoneName(d, m[1])}.`],
  [/^zones\[(\d+)\]\.setpoints\.cool_c$/, (m, d) => `Set the cooling setpoint for ${zoneName(d, m[1])}.`],
  [/^zones\[(\d+)\]\.infiltration_q50$/, (m, d) => `Set the air leakage (q50) for ${zoneName(d, m[1])}.`],
  [/^zones\[(\d+)\]\.rooms$/, (m, d) => `Set the number of rooms in ${zoneName(d, m[1])}.`],
  [/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.flow_rate(_basis)?$/, (m, d) => `Set the ventilation flow for ${zoneName(d, m[1])}.`],
  [/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.control_schedule_ref$/, (m, d) => `Say when the ventilation runs in ${zoneName(d, m[1])}.`],
  [/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.recovery_sensible_pct$/, (m, d) => `Set the MVHR heat recovery for ${zoneName(d, m[1])}.`],
  // Brief 128: a summer bypass needs both its temperatures (Systems, the MVHR's Summer bypass).
  [/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.bypass_above_c$/, (m, d) => `The MVHR serving ${zoneName(d, m[1])} has a summer bypass: set the room temperature it opens above (Systems).`],
  [/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.bypass_outdoor_min_c$/, (m, d) => `The MVHR serving ${zoneName(d, m[1])} has a summer bypass: set the least outdoor temperature it opens at (Systems).`],
  [/^building\.thermal_bridging\./, () => 'Set the thermal bridging for the building.'],
  [/^building\.site\.exposure$/, () => 'Set the site exposure (sheltered, normal or exposed).'],
  [/^zones\[(\d+)\]\.profile_refs\.lighting$/, (m, d) => `Lighting in ${zoneName(d, m[1])} is stated in lux, so it needs a lighting system with its efficacy (W/m² per 100 lux).`],
  [/^system_groups\[(\d+)\]\.efficacy_w_m2_per_100lux$/, (m, d, msg) => msg.startsWith('required: ')
    ? `The lighting system "${d?.system_groups[Number(m[1])]?.label || d?.system_groups[Number(m[1])]?.id}" needs its efficacy (W/m² per 100 lux): ${msg.slice(10).split(',')[0]}.`
    : `${msg.charAt(0).toUpperCase()}${msg.slice(1)}.`],
  [/^profiles\[(\d+)\]\.(\w+)/, (m, d) => `The space type "${profileLabel(d, m[1])}" needs ${FIELD[m[2]] ?? m[2].replace(/_/g, ' ')}.`],
]
const FIELD: Record<string, string> = {
  radiant_fraction: 'a radiant fraction', sensible_w_per_person: 'heat per person', occupancy_rate: 'an occupancy rate',
  magnitude: 'its lighting level (lux), or a lighting power stated in W/m²', active: 'an equipment power (W/m²)', baseload: 'an always-on equipment power (W/m²)',
  relationship_to_occupancy: 'how it follows occupancy', gain_fraction: 'a gain fraction', area_share: 'an area share',
  daylight_factor: 'a daylight factor', standby_factor: 'a standby factor', schedule: 'a schedule', density: 'a density',
}
const EMITTER_FIELD: Record<string, string> = {
  count: 'how many there are', rated_output_w: 'the rated output (W)', radiant_fraction: 'the radiant fraction',
  system_group_id: 'the heating system that feeds it', rated_flow_c: 'the rated flow temperature', rated_return_c: 'the rated return temperature',
  rated_room_c: 'the rated room temperature', exponent_n: 'the exponent (n)',
  source_surface_id: 'the floor its pipes are in', source_layer_index: 'the layer its pipes run along',
}
const zoneName = (d: ModelDocument | null, i: string) => `"${d?.zones[Number(i)]?.name || `zone ${Number(i) + 1}`}"`
/** Who a control map entry is about, in the person's words: the windows of a room by its name, a system by its label. */
function controlOwner(d: ModelDocument, i: number): string {
  const c = d.controls[i]
  if (!c) return `controls[${i}]`
  const zi = d.zones.findIndex((z) => z.id === c.target.ref)
  if (c.target.kind === 'window' && zi >= 0) return `the windows in ${zoneName(d, String(zi))}`
  if (c.target.kind === 'system' || c.target.kind === 'lighting') { const g = d.system_groups.find((x) => x.id === c.target.ref); if (g) return `"${g.label || g.id}"` }
  // A ventilation system's control names its zone entries (`${id}_vent`, toDocument), which carry its label.
  if (c.target.kind === 'ventilation') { const v = d.zones.flatMap((z) => z.ventilation).find((x) => x.id === c.target.ref); if (v) return `"${v.label || v.id}"` }
  return `the control of "${c.target.ref}"`
}
const profileLabel = (d: ModelDocument | null, i: string) => d?.profiles[Number(i)]?.label || d?.profiles[Number(i)]?.id || `profile ${i}`

/** One missing input in plain words; the engine's own message when there is no wording for its path. */
export function explain(path: string, message: string, doc: ModelDocument | null): Missing {
  // Briefs 130–138: their refusals name the thing and where it is typed (capabilityWords.ts).
  const cw = capabilityWords(path, message, doc)
  if (cw) return { path, what: cw }
  // Brief 109: heating hours and setbacks, in words (the engine's refusals in zoneSetpointHours).
  const hz = path.match(/^zones\[(\d+)\]\.setpoints(\.hours_ref|\.setback_c)?$/)
  if (hz && message !== 'required') {
    const zn = zoneName(doc, hz[1])
    if (hz[2] === '.hours_ref') {
      if (message.startsWith('a setback needs')) return { path, what: `Choose the hours ${zn} is heated in, so its setback knows when to apply.` }
      if (message.startsWith('no profile')) return { path, what: `The hours chosen for ${zn} no longer exist. Choose them again.` }
      return { path, what: `The hours for ${zn} must be a schedule: ${message}.` }
    }
    if (hz[2] === '.setback_c') return { path, what: `In ${zn}, ${message}.` }
    return { path, what: `Set a heating or cooling setpoint for ${zn}, or take away its hours.` }
  }
  // Brief 137: daylight dimming and occupancy sensing refusals carry their own reason; name the owner, keep the reason.
  const dl = path.match(/^zones\[(\d+)\]\.daylight/) ?? path.match(/^system_groups\[(\d+)\]\.(daylight_control|occupancy_factor_fo)/)
  const dlp = path.match(/^profiles\[(\d+)\]\.(daylight_factor|relationship_to_occupancy)$/)
  if (dl || (dlp && /daylight dimming|F_O/.test(message)) || (path === 'weather' && /daylight/.test(message))) {
    const owner = path.startsWith('zones') ? `Daylight in ${zoneName(doc, dl![1])}` : path.startsWith('system_groups') ? `The lighting system "${doc?.system_groups[Number(dl![1])]?.label || doc?.system_groups[Number(dl![1])]?.id}"` : dlp ? `The lighting "${profileLabel(doc, dlp[1])}"` : 'The weather file'
    return { path, what: `${owner} (${path.split('.').slice(1).join('.') || path}): ${message}.` }
  }
  // 3 Dec 2026 (student tower): the engine names the zone by its id ("z9") and "the control map"; say the room and the step.
  const ow = path.match(/^zones\[(\d+)\]$/)
  if (ow && message.includes('has opening windows')) {
    return { path, what: `The windows in ${zoneName(doc, ow[1])} open, but nothing says when. On Controls, give its space type a window rule (who opens them and when), or make its glazing type one that does not open.` }
  }
  const dt = path.match(/^profiles\[(\d+)\]\.day_types\.(\w+)$/)
  if (dt) return { path, what: `The schedule "${profileLabel(doc, dt[1])}", ${message.replace(/^\w+ hour/, (x) => `${x.split(' ')[0]}, hour`)}.` }
  for (const [re, f] of WORDS) {
    const m = path.match(re)
    if (m) return { path, what: f(m, doc, message) }
  }
  // Brief 108: emitters and their system's design temperatures, in words; the engine's reason kept when it is not "required".
  const sentence = (head: string, field: string) => ({ path, what: message.startsWith('required') ? `Set ${field} for ${head}.` : `${head.charAt(0).toUpperCase()}${head.slice(1)}: ${message.replace(/^required: /, '')}.` })
  const g = path.match(/^system_groups\[(\d+)\]\.design_(flow|return)_c$/)
  if (g) {
    const sg = doc?.system_groups[Number(g[1])]
    return sentence(`the heating system "${sg?.label || sg?.id || g[1]}"`, `the ${g[2]} temperature its emitters run at`)
  }
  const e = path.match(/^zones\[(\d+)\]\.emitters\[(\d+)\]\.(\w+)$/)
  if (e) {
    const em = doc?.zones[Number(e[1])]?.emitters[Number(e[2])]
    return sentence(`the emitter "${em?.label || em?.id || e[2]}" in ${zoneName(doc, e[1])}`, EMITTER_FIELD[e[3]] ?? e[3].replace(/_/g, ' '))
  }
  return { path, what: `${message.charAt(0).toUpperCase()}${message.slice(1)} (${path}).` }
}

/** What a run needs that the document does not state yet, all at once. */
export function preflight(doc: ModelDocument, weather: WeatherChoice | null, items: readonly LibraryItem[]) {
  const missing: Missing[] = []
  if (!weather) missing.push({ path: 'weather', what: 'Choose a weather file.' })
  const lib = resolveConstructions(doc, items)
  missing.push(...lib.missing)
  if (doc.building.thermal_bridging.mode == null) missing.push({ path: 'building.thermal_bridging.mode', what: 'Set the thermal bridging for the building.' })
  doc.zones.forEach((z, i) => {
    // A zone that states its control and one setpoint is heated only (or cooled only): the other side floats, and the
    // engine is told so by a null setpoint (no system for it, Rule 8). With no control stated, both are still to set.
    const sp = z.setpoints
    // Brief 123: an unheated loft has no setpoints (the schema refuses them); it needs only its air.
    if (z.conditioning === 'unconditioned') return
    if (sp.control_strategy == null || (sp.heat_c == null && sp.cool_c == null)) {
      if (sp.heat_c == null) missing.push(explain(`zones[${i}].setpoints.heat_c`, 'required', doc))
      if (sp.cool_c == null) missing.push(explain(`zones[${i}].setpoints.cool_c`, 'required', doc))
    }
    if (z.infiltration_q50 == null && z.infiltration_ach == null) missing.push(explain(`zones[${i}].infiltration_q50`, 'required', doc))
  })
  // Brief 119: an emitter that names a catalogue item states the item's own figures (Rule 3: the reference never fills).
  for (const m of checkCatalogueRefs(doc)) missing.push({ path: m.path, what: `An emitter in ${zoneName(doc, m.path.match(/^zones\[(\d+)\]/)![1])} ${m.what}.` })
  return { missing, library: lib.library, drafts: lib.drafts }
}

/** Brief 119 Part 3: the engine's sizing of zone `zi` with the catalogue's suggestion (see CatalogueSuggestion). */
function withCatalogue(doc: ModelDocument, zi: number, s: EngineZoneSizing): ZoneSizing {
  const none = { ...s, catalogue: null }
  if (!(s.shortfall_w > 0) || s.needed_rated_w == null || s.rated_now_w == null) return none
  const wet = doc.zones[zi].emitters.filter((e) => e.heats && e.system_group_id != null)
  const refs = wet.map((e) => e.catalogue_ref)
  if (refs.length === 0 || refs.some((r) => r == null)) return none
  const c = CATALOGUES[refs[0]!.catalogue]
  if (!c || refs.some((r) => r!.catalogue !== c.id)) return none
  const heights = new Set(refs.map((r) => c.items.find((x) => x.id === r!.item)?.height_mm))
  if (heights.size !== 1) return none
  const h = [...heights][0]!
  const extra = s.needed_rated_w - s.rated_now_w
  const sug = suggestItem(c, h, extra)
  if (!sug) return none
  const it = sug.item
  return { ...s, catalogue: { catalogue: c.id, title: c.title, item: it.id, type: it.type, height_mm: it.height_mm, length_mm: it.length_mm, output_w: it.output_w, count: sug.count, extra_rated_w: extra } }
}

/**
 * The document a run reads (simulate, and Brief 123's EnergyPlus input): checked against the schema, an older version
 * upgraded where that fills nothing, else refused in words.
 */
export function readRunDocument(input: unknown): { ok: true; doc: ModelDocument } | { ok: false; missing: Missing[] } {
  let doc: ModelDocument
  try {
    const v = (input as { schema_version?: unknown })?.schema_version
    const parsed = ModelDocument.safeParse(input)
    if (parsed.success) doc = parsed.data
    else if (v === '2.3' || v === '2.4' || v === '2.5' || v === '2.6' || v === '2.7' || v === '2.8' || v === '2.9' || v === '2.10' || v === '2.11') doc = upgradeDocument(input)  // 2.3 → 2.4 adds empty emitter lists (Brief 108), 2.4 → 2.5 null source fields (Brief 109), 2.5 → 2.6 null design conditions (Brief 117), 2.6 → 2.7 no cooling units (Brief 119), 2.7 → 2.8 hot water use onto the spaces, no lux guessed (Brief 112, review F2), 2.8 → 2.9 no DHW priority (Brief 120), 2.9 → 2.10 no pumps, other loads or control entries (Brief 114), 2.10 → 2.11 today's air method written explicitly (Brief 115), 2.11 → 2.12 today's 250 kJ/K·m² contents to ISO 52016-1's 10 kJ/K·m² (Brief 124 D2); nothing else is filled
    else if (v !== undefined && parsed.error.issues.some((i) => i.path[0] === 'schema_version')) {
      // An older document is not run here (review F1): the 2.2 → 2.3 upgrade states today's gain fallbacks, which is
      // right for a document converted from today's tool and wrong for one drawn in the editor. The editor writes the
      // current version; an older saved plan is brought up to date by the editor, which shows what it fills.
      upgradeDocument(input)  // still read, so a document that cannot be read says why
      return { ok: false as const, missing: [{ path: 'schema_version', what: `This building was saved in an older format (${String(v)}). Open it in the editor and save it again before results can be shown.` }] }
    } else return { ok: false as const, missing: parsed.error.issues.slice(0, 12).map((i) => explain(i.path.join('.'), i.message, null)) }
  } catch (e) {
    return { ok: false as const, missing: [{ path: 'schema_version', what: `The building cannot be read (${(e as Error).message}).` }] }
  }
  return { ok: true, doc }
}

/**
 * Brief 133: the ground floor's method and effective U in words, read from the run's one `ground` block (absent under
 * today's method, which says nothing new).
 */
export function groundNotes(results: ModelResults): string[] {
  const g = results.ground
  if (!g) return []
  const A = g.floors.reduce((t, f) => t + f.area_m2, 0)
  const u = g.floors.reduce((t, f) => t + f.u_iso_w_per_m2k * f.area_m2, 0) / A, uL = g.floors.reduce((t, f) => t + f.u_layers_w_per_m2k * f.area_m2, 0) / A
  const tv = g.floors[0].theta_virtual_c
  return [`Ground floor: ${g.label}; exposed perimeter ${g.exposed_perimeter_m.toFixed(1)} m (${g.perimeter_source === 'stated' ? 'stated' : 'from the drawing'}), walls ${(g.wall_thickness_m * 1000).toFixed(0)} mm. Effective U ${u.toFixed(3)} W/m²K (its layers alone ${uL.toFixed(3)}), ${Math.max(...tv) - Math.min(...tv) < 1e-9 ? `against a ground held at the annual mean outdoor temperature, ${tv[0].toFixed(1)} °C, all year (suspended floor: steady part only)` : `against a ground that runs ${Math.min(...tv).toFixed(1)} to ${Math.max(...tv).toFixed(1)} °C over the year, a little behind the seasons (ISO 13370 Annex F)`}. Not modelled: ${g.not_modelled.join('; ')}.`]
}

/** Brief 125: the run's outside film in words: how it was worked out, the terrain it took, and whether rain was known. */
function methodNotes(doc: ModelDocument, w: Weather, options: RunOptions): string[] {
  if (options.surface_physics?.outside_convection !== 'doe2') return []
  const { terrain, stated } = siteTerrain(doc.building.site)
  const words = { Country: 'open country', Suburbs: 'suburbs', City: 'a city centre' }[terrain]
  const rain = rainInputs(w.hours)
  const notes = [
    `Outside surfaces lose heat to the air as EnergyPlus works it out (its DOE-2 method): from the wind at each surface's height${stated ? `, for ${words}` : `, for ${words} (the site states no terrain; set it on Project)`}, and whether the wind is on that face.`
      + (rain.rain_code || rain.precipitation_mm ? ' Surfaces are wet while it rains, from the weather file.' : ' This weather file has no rain information, so surfaces are never wet.'),
  ]
  if (options.surface_physics?.outside_longwave === 'energyplus') {
    const est = skyInfrared(w.hours).estimated
    notes.push(`Outside surfaces see the sky, the ground and the air as EnergyPlus works it out, with the sky's temperature from the weather file's own sky radiation${est ? ` (${est.toLocaleString('en-GB')} hours missing it are estimated from cloud and humidity, as EnergyPlus does)` : ''}.`)
  }
  if (options.surface_physics?.inside_convection === 'tarp') notes.push("Inside surfaces give heat to the room's air as EnergyPlus works it out (its TARP method, and ISO 15099 for windows), from each surface's temperature.")
  if (options.surface_physics?.window === 'energyplus') notes.push("Windows are modelled as EnergyPlus's simple glazing: the glass's own resistance from the stated U, and a glass emissivity of 0.84.")
  if (options.air_heat_capacity === 'outdoor') notes.push('Outdoor air coming in carries heat by its own density and humidity each quarter hour, as EnergyPlus does.')
  return notes
}

/** One zone's adaptive-comfort result under one pass rule, without the hourly arrays. */
export type OverheatingVerdict = Omit<AdaptiveResult, 'hourly_delta_k' | 'daily_running_mean_c' | 'daily_max_c' | 'period'>
export interface OverheatingZone {
  id: string; name: string
  /** True where the zone has a cooling setpoint: TM52 and BB101's adaptive method is for free-running rooms only. */
  cooled: boolean
  occupied_hours: number
  /** By comfort category, then pass rule. */
  by_category: Record<ComfortCategory, { bb101: OverheatingVerdict; tm52: OverheatingVerdict }>
}
export interface OverheatingSummary {
  period: { from_day: number; to_day: number }
  /** Daily running mean outdoor temperature, °C (one per day of the weather year): the same for every zone. */
  running_mean_c: number[]
  zones: OverheatingZone[]
}

/** Every occupied zone's TM52 / BB101 criteria from the run's operative temperatures (see Summary.overheating). */
export function overheatingOf(doc: ModelDocument, results: ModelResults, weather: Weather): OverheatingSummary | null {
  const te = weather.hours.dry_bulb
  const days = weather.hours.count / 24
  const period = mayToSeptember(days)
  let gains: ReturnType<typeof zoneGains>
  try { gains = zoneGains(doc, weather.hours) } catch { return null }
  const zones: OverheatingZone[] = []
  let trm: number[] = []
  results.zones.forEach((z, i) => {
    const pres = gains[i]?.occupancy?.presence
    if (!pres) return
    const occ = Float64Array.from(pres, (x) => (x > 0 ? 1 : 0))
    let any = false
    for (let h = period.from_day * 24; h < (period.to_day + 1) * 24 && !any; h++) any = occ[h] > 0
    if (!any) return
    const strip = (a: AdaptiveResult): OverheatingVerdict => { const { hourly_delta_k: _h, daily_running_mean_c: _r, daily_max_c: _m, period: _p, ...v } = a; return v }
    const by = {} as OverheatingZone['by_category']
    for (const category of ['I', 'II', 'III'] as const) {
      const one = (method: 'bb101' | 'tm52') => assessAdaptive({ operative_c: z.hourly.theta_operative_c, outdoor_c: te, occupied: occ, category, method })
      const b = one('bb101')
      if (!trm.length) trm = Array.from(b.daily_running_mean_c)
      by[category] = { bb101: strip(b), tm52: strip(one('tm52')) }
    }
    zones.push({ id: z.zone_id, name: doc.zones[i].name, cooled: doc.zones[i].setpoints.cool_c != null, occupied_hours: by.II.bb101.occupied_hours, by_category: by })
  })
  return zones.length ? { period, running_mean_c: trm, zones } : null
}

export function simulate(
  input: unknown,
  deps: { weather: WeatherChoice | null; constructions?: readonly LibraryItem[]; options?: RunOptions; level?: Level; fabric_heat_c?: number | null; what_if?: WhatIf; hourly?: boolean; series?: boolean },
): SimulateResult {
  const level = deps.level ?? 'systems'
  if (!LEVELS.includes(level)) return { ok: false, missing: [{ path: 'level', what: `Unknown results level "${String(level)}".` }] }
  const fabricC = level === 'fabric' ? deps.fabric_heat_c ?? null : null
  if (level === 'fabric' && (fabricC == null || !Number.isFinite(fabricC))) return { ok: false, missing: [{ path: 'fabric_heat_c', what: 'Fabric only needs the temperature every room is heated to.' }] }
  const read = readRunDocument(input)
  if (!read.ok) return read
  let doc = read.doc
  doc = levelDocument(doc, level, fabricC)
  const pre = preflight(doc, deps.weather, deps.constructions ?? CONSTRUCTIONS)
  if (pre.missing.length) return { ok: false, missing: pre.missing }
  const weather = deps.weather!
  const options = deps.options ?? runOptionsFor(doc)
  const run = (d: ModelDocument, o: RunOptions) => runModel(d, weather.weather, pre.library, o)
  let results: ModelResults
  try {
    results = run(doc, options)
  } catch (e) {
    const m = engineMissing(e, doc)
    if (m) return { ok: false, missing: [m] }
    throw e
  }
  // By term, summed over the given zones' lines. The building leaves heat between zones out (it cancels); a zone keeps it.
  const byTerm = (zs: ModelResults['zones'], interzone: boolean) => {
    const m = new Map<BreakdownLine['term'], number>()
    for (const z of zs) for (const l of z.breakdown) if (interzone || l.term !== 'interzone') m.set(l.term, (m.get(l.term) ?? 0) + l.kwh)
    return [...m].map(([term, kwh]) => ({ term, kwh }))
  }
  const surf = new Map(doc.surfaces.map((x) => [x.id, x]))
  // A surface's kind from zone `zid`'s side: the zone_b side of an interzone floor is a ceiling, and the other way round.
  const kindFor = (sid: string, zid: string): SurfaceKind => {
    const x = surf.get(sid)
    if (!x) throw new Error(`breakdown line names surface "${sid}", which the document does not have`)
    if (x.zone_b === zid && x.zone_a !== zid) return x.kind === 'floor' ? 'ceiling' : x.kind === 'ceiling' ? 'floor' : x.kind
    return x.kind
  }
  const bySurface = (zs: ModelResults['zones'], interzone: boolean): SurfaceLine[] => {
    const m = new Map<string, SurfaceLine>()
    for (const z of zs) for (const l of z.breakdown) {
      if (l.surface_id == null || (!interzone && l.term === 'interzone')) continue
      const kind = kindFor(l.surface_id, z.zone_id), key = `${kind}|${l.term}`
      const e = m.get(key) ?? { kind, term: l.term, kwh: 0 }
      e.kwh += l.kwh; m.set(key, e)
    }
    return [...m.values()]
  }
  const windowSolar = (zs: ModelResults['zones']): WindowSolar[] => {
    const m = new Map<Facing, WindowSolar>()
    for (const z of zs) for (const l of z.breakdown) {
      if (l.surface_id == null || (l.term !== 'solar_transmitted' && l.term !== 'glazing_solar_absorbed')) continue
      const facing = facingOf(surf.get(l.surface_id)!)
      const e = m.get(facing) ?? { facing, transmitted_kwh: 0, absorbed_kwh: 0 }
      if (l.term === 'solar_transmitted') e.transmitted_kwh += l.kwh; else e.absorbed_kwh += l.kwh
      m.set(facing, e)
    }
    return FACINGS.filter((f) => m.has(f)).map((f) => m.get(f)!)
  }
  const split = (unmet: number, sys: number, both: number): ShortSplit => ({ unmet_hours: unmet, system_short_hours: sys, both_short_hours: both, own_short_hours: unmet - sys - both })
  const bHeat = readBuildingHourlyW(results, 'heating'), bCool = readBuildingHourlyW(results, 'cooling')
  const hoursOf = zoneSetpointHours(doc, weather.weather.hours)
  const kept: { systems?: SystemsResults } = {}
  const summary: Summary = {
    engine: results.engine, run_ms: results.run_ms, steps_per_hour: options.time_step?.steps_per_hour ?? 1,
    weather: { file_name: weather.file_name, station: weather.station, sha256: weather.sha256, label: weatherLabel(weather) },
    // Brief 139: a morphed year says how it was made, with the rest of the method. Brief 133: the ground's method notes.
    method_notes: [...methodNotes(doc, weather.weather, options), ...groundNotes(results), ...(weather.future?.kind === 'morphed' ? weather.future.notes.map((n) => `Future weather. ${n}`) : weather.future?.kind === 'stated' ? [`Future weather: a file stated to be ${weather.future.stated}; read as any EPW.`] : [])],
    obstructions: results.obstructions ?? null,
    building: {
      floor_m2: readDocFloorM2(doc),
      heating_kwh: readBuildingHeatingKwh(results), cooling_kwh: readBuildingCoolingKwh(results),
      peak_heating_w: readBuildingPeakW(results, 'heating'), peak_cooling_w: readBuildingPeakW(results, 'cooling'),
      monthly: monthly(bHeat, bCool),
    },
    zones: results.zones.map((z, i) => ({
      id: z.zone_id, name: doc.zones[i].name, floor_m2: doc.zones[i].area_m2, heating_kwh: z.annual.heating_kwh, cooling_kwh: z.annual.cooling_kwh,
      heated: doc.zones[i].setpoints.heat_c != null, cooled: doc.zones[i].setpoints.cool_c != null, unconditioned: doc.zones[i].conditioning === 'unconditioned', breakdown: byTerm([z], true),
      monthly: monthly(z.hourly.heating_w, z.hourly.cooling_w), by_surface: bySurface([z], true), window_solar: windowSolar([z]),
      hours: hoursOf[i] && doc.zones[i].setpoints.heat_c != null ? zoneHours(z, doc.zones[i].setpoints, hoursOf[i]!, weather.weather.hours.dry_bulb, options.control) : null,
      short: {
        heating: z.annual.system_short_heating_hours_in_use == null ? null : split(z.annual.unmet_heating_hours_in_use ?? 0, z.annual.system_short_heating_hours_in_use, z.annual.both_short_heating_hours_in_use ?? 0),
        cooling: z.annual.system_short_cooling_hours_in_use == null ? null : split(z.annual.unmet_cooling_hours_in_use ?? 0, z.annual.system_short_cooling_hours_in_use, z.annual.both_short_cooling_hours_in_use ?? 0),
      },
      air: z.air ? { leakage: z.air.leakage, hours_windows_open: z.air.hours_windows_open } : null,
      moisture: (() => {
        const m = readZoneMoisture(z)
        return m ? {
          method: m.method, people: m.people ? `${m.people.latent_w_per_person} W latent a person (${m.people.source})` : null, coil: m.cooling_coil, dehumidify: m.dehumidify, humidify: m.humidify,
          rh_mean: m.annual.rh_pct.mean, rh_max: m.annual.rh_pct.max, hours_above_70: m.annual.hours_rh_above_70, hours_below_30: m.annual.hours_rh_below_30,
          latent_cooling_kwh: m.annual.latent_cooling_kwh, humidification_kwh: m.annual.humidification_kwh, assumes: m.assumes,
        } : null
      })(),
    })),
    plants: results.plants.map((p) => {
      const g = doc.system_groups.find((x) => x.id === p.id)!
      return {
        id: p.id, label: g.label || `${SERVICE_WORDS[p.service]} system`, service: p.service, capacity_kw: p.cap_w / 1000,
        hours_short: p.hours_short, delivered_kwh: p.delivered_kwh,
        hot_water_first_kwh: p.reserved_kwh, hot_water_short_hours: p.hot_water_short_hours, hot_water_short_kwh: p.hot_water_short_kwh, min_flow_c: p.min_flow_c,
      }
    }),
    breakdown: byTerm(results.zones, false),
    by_surface: bySurface(results.zones, false),
    window_solar: windowSolar(results.zones),
    hourly: deps.hourly ? { heating_w: bHeat, cooling_w: bCool } : null,
    series: null,
    drafts: pre.drafts,
    level, fabric_heat_c: fabricC,
    energy: level === 'systems' ? energyOf(doc, results, weather, kept) : null,
    emitters: null,
    design_heat_loss: null,
    overheating: level === 'fabric' ? null : overheatingOf(doc, results, weather.weather),
  }
  summary.emitters = emitterSummary(doc, results, options, run, weather, deps.what_if ?? null)
  if (deps.series) summary.series = seriesCatalogue(doc, results, weather.weather, hoursOf, kept.systems ?? null)
  // The design heat loss sizes the installed kit, so only the full run has one (as energy): the fabric and spaces copies
  // have no emitters and no mechanical ventilation, and their heat loss would leave those out.
  summary.design_heat_loss = level === 'systems' ? designSummary(doc, results, weather, deps.what_if ?? null) : null
  return { ok: true, results, summary }
}

/** Brief 109 Part 4: a scheduled zone's hours below, peaks and morning recovery (see ZoneHours). */
function zoneHours(z: ModelResults['zones'][number], set: { heat_c: number | null; setback_c?: number | null }, sh: ZoneSetpointHours, te: ArrayLike<number>, control: RunOptions['control']): ZoneHours {
  const H = z.hourly.heating_w.length, q = z.hourly.heating_w
  const ctl = control === 'operative' ? z.hourly.theta_operative_c : z.hourly.theta_air_c
  const use = sh.in_use, sp = sh.hourly.heat_c
  let morning: ZoneHours['morning_peak'] = null, steady: ZoneHours['later_peak'] = null
  const starts: { day: number; h: number; tmean: number }[] = []
  for (let d = 0; d * 24 < H; d++) {
    let first = -1
    for (let i = 0; i < 24; i++) {
      const h = d * 24 + i
      if (!use[h]) continue
      if (first < 0) {
        first = h
        if (!morning || q[h] > morning.w) morning = { w: q[h], hour: h }
      } else if (!steady || q[h] > steady.w) steady = { w: q[h], hour: h }
    }
    // A cold morning starts from below the setpoint (the hour before was set back).
    if (first > 0 && ctl[first - 1] < sp[first] - UNMET_K) {
      let t = 0
      for (let i = 0; i < 24; i++) t += te[d * 24 + i]
      starts.push({ day: d, h: first, tmean: t / 24 })
    }
  }
  let recovery: ZoneHours['recovery'] = null
  if (starts.length) {
    const cold = [...starts].sort((a, b) => a.tmean - b.tmean).slice(0, Math.max(1, Math.round(starts.length / 4)))
    const took: number[] = []
    let notReached = 0
    for (const m of cold) {
      let h = m.h
      while (h < (m.day + 1) * 24 && use[h] && ctl[h] < sp[h] - UNMET_K) h++
      if (h < (m.day + 1) * 24 && use[h]) took.push(h - m.h); else notReached++
    }
    took.sort((a, b) => a - b)
    const median = took.length ? (took.length % 2 ? took[(took.length - 1) / 2] : (took[took.length / 2 - 1] + took[took.length / 2]) / 2) : null
    recovery = { mornings: cold.length, median_h: median, not_reached: notReached }
  }
  return {
    setpoint_c: set.heat_c!, setback_c: set.setback_c ?? null, in_use_hours: z.annual.in_use_hours, unmet_in_use_hours: z.annual.unmet_heating_hours_in_use, min_in_use_c: z.annual.min_control_in_use_c,
    morning_peak: morning, later_peak: steady, limited: z.emitters != null, recovery,
  }
}

const FACINGS: readonly Facing[] = ['N', 'E', 'S', 'W', 'horizontal']
/** A window's facing: `horizontal` below 45° tilt (a rooflight), else the 90° sector its azimuth falls in. */
export function facingOf(s: { azimuth_deg: number | null; tilt_deg: number }): Facing {
  if (s.tilt_deg < 45 || s.azimuth_deg == null) return 'horizontal'
  const a = ((s.azimuth_deg % 360) + 360) % 360
  return a >= 315 || a < 45 ? 'N' : a < 135 ? 'E' : a < 225 ? 'S' : 'W'
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
/** Hourly W (one non-leap year, 8,760 hours from 1 January) to kWh by month. */
export function monthly(heat: ArrayLike<number>, cool: ArrayLike<number>): Monthly {
  if (heat.length !== 8760 || cool.length !== 8760) throw new Error(`monthly totals need 8,760 hours, not ${heat.length}`)
  const out: Monthly = { heating_kwh: [], cooling_kwh: [] }
  let h = 0
  for (const d of MONTH_DAYS) {
    let a = 0, b = 0
    for (const end = h + d * 24; h < end; h++) { a += heat[h]; b += cool[h] }
    out.heating_kwh.push(a / 1000); out.cooling_kwh.push(b / 1000)
  }
  return out
}

/** What the engine refused, named by its path; null for anything else (a fault, rethrown). */
function engineMissing(e: unknown, doc: ModelDocument): Missing | null {
  const err = e as Error & { path?: string }
  if (typeof err?.path !== 'string') return null
  const msg = err.message.startsWith(`${err.path}: `) ? err.message.slice(err.path.length + 2) : err.message
  return explain(err.path, msg, doc)
}

/**
 * Brief 108 Part 4. Sizing needs each zone's peak with its emitters unlimited: a second run of the same document,
 * the emitters' radiant share kept and their output not limited (`emitter_limit: 'none'`). The what-if changes only
 * the wet heating systems' design temperatures, runs capped and unlimited again, and reports the same lines.
 *
 * Brief 109 decision 4 (review F1): the sizing run is heated to the setpoint at every hour, with no hours and no
 * setback. With them, the unlimited peak is the Monday-morning recovery (Bridgewater storey 1: 328.4 kW against
 * 23.2 kW), and sizing to it would ask for emitters an order of magnitude too big. How the sized room recovers from
 * its setback is the capped run's, shown by the heating hours panel.
 */
export function steadyDocument(doc: ModelDocument): ModelDocument {
  if (!doc.zones.some((z) => z.setpoints.hours_ref != null || z.setpoints.heat_ref != null || z.setpoints.cool_ref != null)) return doc
  const d = structuredClone(doc)
  // Brief 121: setpoint profiles go too; heat_c and cool_c are their in-use values.
  for (const z of d.zones) { z.setpoints.hours_ref = null; z.setpoints.setback_c = null; z.setpoints.heat_ref = null; z.setpoints.cool_ref = null }
  return d
}

/** Brief 108 Part 4: each zone's emitters sized on the steady run (see steadyDocument), and how the capped run went. */
function emitterSummary(
  doc: ModelDocument, results: ModelResults, options: RunOptions, run: (d: ModelDocument, o: RunOptions) => ModelResults,
  weather: WeatherChoice, whatIf: WhatIf | null,
): EmitterSummary | null {
  if (!doc.zones.some((z) => z.emitters.length > 0)) return null
  const unlimited = (d: ModelDocument) => run(steadyDocument(d), { ...options, emitter_limit: 'none' })
  const sized = (d: ModelDocument, capped: ModelResults, free: ModelResults): EmitterZone[] =>
    capped.zones.flatMap((z, i) => {
      if (!z.emitters) return []
      return [{
        id: z.zone_id, name: d.zones[i].name,
        ...withCatalogue(d, i, zoneSizing(d, i, z.emitters, free.zones[i].annual.peak_heating_w)),
        ...(d.zones[i].setpoints.hours_ref != null
          ? { unmet_hours: z.annual.unmet_heating_hours_in_use, min_c: z.annual.min_control_in_use_c ?? readZoneMinControlC(z), in_use: true }
          : { unmet_hours: z.annual.unmet_heating_hours, min_c: readZoneMinControlC(z), in_use: false }),
        hours_at_cap: z.emitters.hours_at_cap,
      }]
    })
  const free = unlimited(doc)
  const zones = sized(doc, results, free)
  // Brief 119: the cooling units against the unlimited run's cooling peak (the what-if moves heating water only).
  const cooling: CoolingZone[] = results.zones.flatMap((z, i) => {
    if (!z.cooling_units) return []
    const peak = free.zones[i].annual.peak_cooling_w, inUse = doc.zones[i].setpoints.hours_ref != null
    return [{
      id: z.zone_id, name: doc.zones[i].name, cap_w: z.cooling_units.cap_w, peak_w: peak, shortfall_w: Math.max(0, peak - z.cooling_units.cap_w),
      unmet_hours: (inUse ? z.annual.unmet_cooling_hours_in_use : z.annual.unmet_cooling_hours) ?? 0,
      max_c: inUse ? z.annual.max_control_in_use_c ?? z.annual.max_control_c : z.annual.max_control_c,  // review F4
      in_use: inUse, hours_at_cap: z.cooling_units.hours_at_cap,
    }]
  })
  const cooling_unstated = doc.zones.flatMap((z, i) =>
    z.setpoints.cool_c != null && !results.zones[i].cooling_units && z.emitters.some((e) => COOLING_KINDS.includes(e.kind) && e.cooling_output_w == null)
      ? [{ id: z.id, name: z.name }] : [])
  if (!whatIf) return { zones, cooling, cooling_unstated, what_if: null }
  const { design_flow_c: flow_c, design_return_c: return_c } = whatIf
  const w = structuredClone(doc)
  let changed = 0
  for (const g of w.system_groups) {
    if (g.service === 'heating' && g.design_flow_c != null) { g.design_flow_c = flow_c; g.design_return_c = return_c; changed++ }
  }
  if (changed === 0) return { zones, cooling, cooling_unstated, what_if: { ok: false, flow_c, return_c, missing: [{ path: 'system_groups', what: 'No heating system states flow and return temperatures, so there is nothing to compare.' }] } }
  let wr: ModelResults
  try { wr = run(w, options) } catch (e) {
    const m = engineMissing(e, w)
    if (m) return { zones, cooling, cooling_unstated, what_if: { ok: false, flow_c, return_c, missing: [m] } }
    throw e
  }
  // Review F10: unlimited, only the radiant share can differ between the two pairs (when a zone mixes fixed and wet
  // emitters, the output weighting moves). Where no zone's share moves, the base run's peaks are the what-if's.
  const same = results.zones.every((z, i) => Math.abs((z.emitters?.radiant_fraction ?? 0) - (wr.zones[i].emitters?.radiant_fraction ?? 0)) < 1e-12)
  return { zones, cooling, cooling_unstated, what_if: { ok: true, flow_c, return_c, heating_kwh: readBuildingHeatingKwh(wr), zones: sized(w, wr, same ? free : unlimited(w)), energy: energyOf(w, wr, weather) } }
}

/** Brief 117: a design heat loss refusal in plain words. */
function designMissing(e: DesignError, doc: ModelDocument): Missing {
  const p = e.path, msg = e.message.slice(p.length + 2)
  const z = p.match(/^zones\[(\d+)\]\.design_internal_c$/)
  if (z) {
    const zn = zoneName(doc, z[1])
    if (msg.includes('unheated')) return { path: p, what: `State the temperature unheated ${zn} is taken to sit at, for the heat lost to it from the rooms next to it.` }
    if (msg.includes('no heating setpoint')) return { path: p, what: `${zn} has no heating setpoint to follow: state its design temperature.` }
    return { path: p, what: `State the design temperature for ${zn}, or let it follow its heating setpoint.` }
  }
  if (p === 'building.design.vent_wind_m_s') return { path: p, what: 'State the wind speed at which the permanent vents are counted for the design heat loss.' }
  return explain(p, msg, doc)
}

/**
 * Brief 117 Part 3: each room's design heat loss (thermal/engine/designHeatLoss.ts, from this run's conductances), and
 * each zone's emitters against it. The emitters are rated with the room at its design temperature: a copy of the
 * document with each heated zone's setpoint at its design temperature, read only by zoneEmitters and zoneSizing.
 */
function designSummary(doc: ModelDocument, results: ModelResults, weather: WeatherChoice, whatIf: WhatIf | null): DesignSummary | null {
  if (doc.building.design == null) return null
  let r: ReturnType<typeof designHeatLoss>
  try { r = designHeatLoss(doc, results.zones, weather.weather) } catch (e) {
    if (e instanceof DesignError) return { ok: false, missing: [designMissing(e, doc)] }
    throw e
  }
  const sizing = (d: ModelDocument) => {
    const at = structuredClone(d)
    r.zones.forEach((z, i) => { if (z.heated) at.zones[i].setpoints.heat_c = z.internal_c })
    const em = zoneEmitters(at)
    return r.zones.map((z, i) => (em[i] && z.heated ? withCatalogue(at, i, zoneSizing(at, i, em[i]!, z.total_w)) : null))
  }
  let base: (ZoneSizing | null)[]
  let other: (ZoneSizing | null)[] | null = null
  try {
    base = sizing(doc)
    if (whatIf) {
      const w = structuredClone(doc)
      for (const g of w.system_groups) if (g.service === 'heating' && g.design_flow_c != null) { g.design_flow_c = whatIf.design_flow_c; g.design_return_c = whatIf.design_return_c }
      other = sizing(w)
    }
  } catch (e) {
    // An emitter that cannot be rated with the room at its design temperature (a flow below it), named by its path.
    const m = engineMissing(e, doc)
    if (m) return { ok: false, missing: [m] }
    throw e
  }
  return {
    ok: true, outdoor_c: r.outdoor_c, outdoor_source: r.outdoor_source, ground_c: r.ground_c,
    warm_up_w_per_m2: r.warm_up_w_per_m2, vent_wind_m_s: r.vent_wind_m_s, building_w: r.building_w, what_if: whatIf,
    systems: results.plants.filter((p) => p.service === 'heating').map((p) => {
      const g = doc.system_groups.find((x) => x.id === p.id)!
      const rooms = systemRoomsDesignW(doc, r, p.id)
      return { id: p.id, label: g.label || 'heating system', capacity_w: p.cap_w, rooms_w: rooms, hot_water_w: p.peak_reserved_w, total_w: rooms + p.peak_reserved_w }
    }),
    zones: r.zones.map((z, i) => {
      const by = new Map<DesignTerm, number>()
      for (const l of z.lines) by.set(l.term, (by.get(l.term) ?? 0) + l.w)
      return {
        id: z.zone_id, name: z.name, floor_m2: doc.zones[i].area_m2, heated: z.heated, internal_c: z.internal_c, internal_source: z.internal_source,
        ach: z.ach, terms: [...by].map(([term, w]) => ({ term, w })), total_w: z.total_w, w_per_m2: z.w_per_m2,
        emitters: base[i], what_if_emitters: other ? other[i] : null,
      }
    }),
  }
}

const SERVICE_WORDS: Record<string, string> = { heating: 'heating', cooling: 'cooling', dhw: 'hot water', lighting: 'lighting', small_power: 'small power', auxiliary: 'auxiliary' }

/** A systems gap in plain words, naming the system or zone. */
function explainSystems(path: string, message: string, doc: ModelDocument): Missing {
  const cw = capabilityWords(path, message, doc)
  if (cw) return { path, what: cw }
  const g = path.match(/^system_groups\[(\d+)\]\.(\w+)$/)
  if (g) {
    const sg = doc.system_groups[Number(g[1])]
    const name = `"${sg?.label || sg?.id}"`
    const what: Record<string, string> = {
      efficiency_metric: sg?.service === 'cooling' ? 'its SEER' : 'its efficiency or SCOP', source: 'what it runs on (gas, electricity, air source…)',
      share_pct: 'a share from 0 to 100 %', control_factor: 'a control factor of 0 or more',
    }
    if (message.startsWith('unknown source') || message.endsWith('runs on electricity')) return { path, what: `The system ${name}: ${message}.` }
    return { path, what: `The system ${name} needs ${what[g[2]] ?? g[2].replace(/_/g, ' ')}.` }
  }
  if (path === 'services.dhw') return { path, what: message.startsWith('a hot water system') ? 'A hot water system is chosen, but no space states how much hot water it uses.' : 'Hot water use is stated on a space, but no hot water system is chosen to heat it.' }
  const z = path.match(/^zones\[(\d+)\]\.dhw$/)
  if (z) return { path, what: `Choose a hot water system for ${zoneName(doc, z[1])}.` }
  const d = path.match(/^services\.dhw\.(\w+)$/)
  if (d) {
    const what: Record<string, string> = {
      storage_setpoint_c: 'the hot water store temperature', tap_outlet_temp_c: 'the tap outlet temperature', cold_supply_temp_c: 'the cold supply temperature',
      load_shape: 'when hot water is used (flat, or following occupancy)', circulation_pump_w: 'the circulation pump power (0 if none)',
    }
    return { path, what: message.startsWith('required') ? `Hot water needs ${what[d[1]] ?? d[1]}.` : `Hot water: ${what[d[1]] ?? d[1]} ${message}.` }
  }
  const pu = path.match(/^system_groups\[(\d+)\]\.pumps/)
  if (pu) { const sg = doc.system_groups[Number(pu[1])]; return { path, what: `The pumps of "${sg?.label || sg?.id}": ${message}.` } }
  const ol = path.match(/^other_loads\[(\d+)\]/)
  if (ol) { const o = doc.other_loads[Number(ol[1])]; return { path, what: `"${o?.label || o?.id}": ${message}.` } }
  const ax = path.match(/^profiles\[(\d+)\]$/)
  if (ax && message.includes('counted twice')) return { path, what: `${message.charAt(0).toUpperCase()}${message.slice(1)}.` }
  const v = path.match(/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.sfp_w_per_l_s$/)
  if (v) return { path, what: `${message.startsWith('state the SFP') ? 'State the fan power as an SFP or as pressure and efficiency, not both,' : 'Set the fan power (SFP)'} for the ventilation in ${zoneName(doc, v[1])}.` }
  const vf = path.match(/^zones\[(\d+)\]\.ventilation\[(\d+)\]\.(fan|demand_co2)\./)
  if (vf) return { path, what: `The ventilation fans in ${zoneName(doc, vf[1])}: ${message}.` }
  return { path, what: `${message.charAt(0).toUpperCase()}${message.slice(1)}.` }
}

export interface CurveSummary {
  id: string; label: string; kind: 'heat_pump' | 'chiller'; method: string; assumes: string[]
  seasonal: number | null; stated_metric: number | null
  hours_running: number; hours_cycling: number; hours_outside_table: number; hours_short: number | null
  cap_min_kw: number; cap_max_kw: number; cop_min: number | null; cop_max: number | null
}

/** `keep` (Brief 127): hands back the systems engine's own result, so the explorer reads the same arrays (no second run). */
export function energyOf(doc: ModelDocument, results: ModelResults, weather: WeatherChoice, keep?: { systems?: SystemsResults }): Summary['energy'] {
  let a: ReturnType<typeof runSystems>
  // Brief 114 review F4: a heating system's pumps with no capacity are sized on its rooms' design heat loss, when the
  // building states its design conditions (one calculation, designHeatLoss; a refusal there is the design line's).
  let design: Map<string, number> | null = null
  if (doc.building.design != null && doc.system_groups.some((g) => g.pumps != null && g.capacity_kw == null && g.service === 'heating')) {
    try {
      const r = designHeatLoss(doc, results.zones, weather.weather)
      design = new Map(doc.system_groups.filter((g) => g.service === 'heating').map((g) => [g.id, systemRoomsDesignW(doc, r, g.id)]))
    } catch (e) { if (!(e instanceof DesignError)) throw e }
  }
  try { a = runSystems(doc, results, weather.weather.hours, design, weather.weather.header) } catch (e) {
    // The served-equals-demand check (Rule 9) failing is a fault in the tool, never a number to show.
    if (e instanceof ServedError) return { ok: false, missing: [{ path: 'systems', what: `The energy check failed (${e.message}). This is a fault in the tool; please report it.` }] }
    throw e
  }
  if (!a.ok) return { ok: false, missing: a.missing.map((m) => explainSystems(m.path, m.message, doc)) }
  const s = a.systems
  if (keep) keep.systems = s
  // Integration (Rule 9): the hourly end-use lines are checked against the end-use totals (accounts.ts); a miss is a fault.
  let hourly: ReturnType<typeof hourlyEndUseLines>, accounts: AccountsSummary
  try {
    hourly = hourlyEndUseLines(s)
    accounts = accountsSummary(runEnergyAccounts(doc.energy, s, weather.weather, runOptionsFor(doc).solar, doc.obstructions != null))
  } catch (e) {
    if (e instanceof ServedError) return { ok: false, missing: [{ path: 'systems', what: `The energy check failed (${e.message}). This is a fault in the tool; please report it.` }] }
    throw e
  }
  return {
    ok: true, eui_kwh_per_m2: readSystemsEui(s), total_kwh: readSystemsTotalKwh(s),
    by_fuel: FUELS.filter((f) => s.by_fuel[f] > 0).map((fuel) => ({ fuel, kwh: s.by_fuel[fuel] })),
    end_uses: s.end_uses.filter((l) => l.kwh > 0),
    systems: s.groups.map((g) => ({ id: g.id, label: g.label || `${SERVICE_WORDS[g.service] ?? g.service} system`, service: g.service, fuel: g.fuel, efficiency: g.efficiency, served_kwh: g.served_kwh, fuel_kwh: g.fuel_kwh, latent_kwh: g.latent_kwh ?? null, latent_fuel_kwh: g.latent_fuel_kwh ?? null })),
    not_modelled: s.not_modelled.map((n) => {
      const m = n.path.match(/^system_groups\[(\d+)\]/)
      const v = n.path.match(/^zones\[(\d+)\]\.ventilation/)
      const c = n.path.match(/^controls\[(\d+)\]/)
      const owner = m ? `"${doc.system_groups[Number(m[1])]?.label || doc.system_groups[Number(m[1])]?.id}"` : v ? `the ventilation in ${zoneName(doc, v[1])}` : c ? controlOwner(doc, Number(c[1])) : n.path
      return `${owner}: ${n.what}`
    }),
    no_hot_water: s.dhw == null,
    water_heaters: s.water_heaters.map((w) => ({ ...w, label: doc.system_groups.find((g) => g.id === w.id)!.label || 'hot water system' })),
    // Review F8: the kWh is the end-use line's (Rule 11), read through readEntryKwh.
    pumps: s.pumps.map((p) => { const g = doc.system_groups.find((x) => x.id === p.id)!; return { ...p, kwh: readEntryKwh(s, 'pumps', p.id), label: g.label || `${SERVICE_WORDS[g.service] ?? g.service} system` } }),
    other_loads: s.other_loads.map((o) => ({ ...o, kwh: readEntryKwh(s, 'auxiliary', o.id) })),
    lighting_controls: s.lighting_controls.map((l) => { const z = doc.zones.find((x) => x.id === l.zone_id); return { ...l, zone_name: z?.name || l.zone_id } }),
    losses: s.losses.map((l) => {
      const g = doc.system_groups.find((x) => x.id === l.group_id)!
      const system = g.label || `${SERVICE_WORDS[g.service] ?? g.service} system`
      const z = l.zone_id == null ? null : doc.zones.find((x) => x.id === l.zone_id)!
      return {
        label: l.kind === 'store' ? `${system}: store` : `${system}: ${l.label || l.id}`, system, kind: l.kind, end_use: l.end_use, room: z ? z.name || z.id : null,
        heat_kwh: l.heat_kwh, into_room_kwh: l.into_room_kwh, useful_kwh: l.useful_kwh, fuel_kwh: l.fuel_kwh, method: l.method, default_from: l.default_from,
      }
    }),
    fans: s.fans.map((f) => ({ ...f, kwh: readEntryKwh(s, 'fans', f.id, f.zone_id) })),
    hourly,
    accounts,
    curves: s.curves.map((c) => ({
      id: c.id, label: doc.system_groups.find((g) => g.id === c.id)!.label || (c.kind === 'heat_pump' ? 'heat pump' : 'chiller'), kind: c.kind, method: c.method, assumes: c.assumes,
      seasonal: readSeasonalCop(s, c.id), stated_metric: c.stated_metric, hours_running: c.hours_running, hours_cycling: c.hours_cycling, hours_outside_table: c.hours_outside_table,
      hours_short: results.plants.find((p) => p.id === c.id)?.hours_short ?? null,
      cap_min_kw: c.cap_min_w / 1000, cap_max_kw: c.cap_max_w / 1000, cop_min: c.cop_min, cop_max: c.cop_max,
    })),
  }
}

/**
 * Brief 131: what the panel shows of the accounts: everything but the PV's hourly arrays (the explorer reads those from
 * the engine's result). A refusal becomes the run's Missing, its path kept.
 */
export interface AccountsSummary {
  peaks: EnergyAccounts['peaks']
  pv: ({ ok: true } & Omit<Extract<NonNullable<EnergyAccounts['pv']>, { ok: true }>['value'], 'arrays' | 'ac_w' | 'use'> & {
    arrays: Omit<PvArrayResult, 'poa_w_m2' | 'tcell_c' | 'dc_w' | 'ac_w'>[]
    self_kwh: number; export_kwh: number; grid_import_kwh: number
  }) | { ok: false; missing: Missing[] } | null
  carbon: ({ ok: true } & Extract<NonNullable<EnergyAccounts['carbon']>, { ok: true }>['value']) | { ok: false; missing: Missing[] } | null
  cost: ({ ok: true } & Extract<NonNullable<EnergyAccounts['cost']>, { ok: true }>['value']) | { ok: false; missing: Missing[] } | null
}
const ACCOUNT_WORDS = { pv: 'Solar PV', carbon: 'Carbon', cost: 'Running cost' } as const
function accountsSummary(a: EnergyAccounts): AccountsSummary {
  const miss = (k: keyof typeof ACCOUNT_WORDS, m: { path: string; message: string }[]) => ({ ok: false as const, missing: m.map((x) => ({ path: x.path, what: `${ACCOUNT_WORDS[k]}: ${x.message} (${x.path}).` })) })
  return {
    peaks: a.peaks,
    pv: a.pv == null ? null : !a.pv.ok ? miss('pv', a.pv.missing) : (() => {
      const { arrays, ac_w: _ac, use, ...rest } = a.pv.value
      void _ac
      return { ok: true as const, ...rest, arrays: arrays.map(({ poa_w_m2: _p, tcell_c: _t, dc_w: _d, ac_w: _a, ...x }) => { void _p; void _t; void _d; void _a; return x }), self_kwh: use.self_kwh, export_kwh: use.export_kwh, grid_import_kwh: use.grid_import_kwh }
    })(),
    carbon: a.carbon == null ? null : a.carbon.ok ? { ok: true, ...a.carbon.value } : miss('carbon', a.carbon.missing),
    cost: a.cost == null ? null : a.cost.ok ? { ok: true, ...a.cost.value } : miss('cost', a.cost.missing),
  }
}


/**
 * Brief 122 P3: the monthly estimate (static), the instant tier on Project, Shape and Fabric. Rule 7: a Static engine,
 * labelled as such; Rule 11: its own result, never merged with the hourly run's `Summary`. The shapes mirror Summary's
 * so the workspace can reuse its balance rows and Monthly chart. The caller passes the document as the level it shows
 * (`levelDocument(doc, 'fabric', heatC)` on Fabric only): nothing is levelled here.
 */
export interface InstantEstimate {
  label: 'Monthly estimate (static)'
  /** Brief 139: the weather it was worked out on (weatherLabel). */
  weather_label: string
  engine: 'monthly-static'
  run_ms: number
  building: { floor_m2: number; heating_kwh: number; cooling_kwh: number }
  monthly: Monthly
  /** The building's balance by term, kWh a year, positive into the building; heating, cooling and gains not used included. */
  breakdown: { term: BreakdownLine['term']; kwh: number }[]
  zones: { id: string; name: string; floor_m2: number; heating_kwh: number; cooling_kwh: number; monthly: Monthly; breakdown: { term: BreakdownLine['term']; kwh: number }[] }[]
  /** What the estimate leaves out, in words (shown with it). */
  notes: string[]
}
export type InstantResult = { ok: true; estimate: InstantEstimate } | { ok: false; missing: Missing[] }

export const MONTHLY_OPTIONS: MonthlyOptions = { solar: RUN_OPTIONS.solar, glazing_solar: RUN_OPTIONS.glazing_solar ?? 'g_value', internal_gains: 'profiles' }

export function instantEstimate(doc: ModelDocument, deps: { weather: WeatherChoice | null; constructions?: readonly LibraryItem[] }): InstantResult {
  const pre = preflight(doc, deps.weather, deps.constructions ?? CONSTRUCTIONS)
  if (pre.missing.length) return { ok: false, missing: pre.missing }
  let r: MonthlyResults
  try { r = runMonthly(doc, deps.weather!.weather, pre.library, MONTHLY_OPTIONS) } catch (e) {
    const m = engineMissing(e, doc)
    if (m) return { ok: false, missing: [m] }
    throw e
  }
  const byTerm = (zs: MonthlyResults['zones']) => {
    const m = new Map<BreakdownLine['term'], number>()
    for (const z of zs) for (const l of z.breakdown) m.set(l.term, (m.get(l.term) ?? 0) + l.kwh)
    return [...m].map(([term, kwh]) => ({ term, kwh }))
  }
  const sum12 = (f: (z: MonthlyResults['zones'][number]) => number[]) => Array.from({ length: 12 }, (_, m) => r.zones.reduce((s, z) => s + f(z)[m], 0))
  return {
    ok: true,
    estimate: {
      label: 'Monthly estimate (static)', weather_label: weatherLabel(deps.weather!), engine: r.engine, run_ms: r.run_ms,
      building: { floor_m2: readDocFloorM2(doc), heating_kwh: r.zones.reduce((s, z) => s + z.heating_kwh, 0), cooling_kwh: r.zones.reduce((s, z) => s + z.cooling_kwh, 0) },
      monthly: { heating_kwh: sum12((z) => z.monthly.heating_kwh), cooling_kwh: sum12((z) => z.monthly.cooling_kwh) },
      breakdown: byTerm(r.zones),
      zones: r.zones.map((z, i) => ({ id: z.zone_id, name: doc.zones[i].name, floor_m2: z.floor_m2, heating_kwh: z.heating_kwh, cooling_kwh: z.cooling_kwh, monthly: z.monthly, breakdown: byTerm([z]) })),
      // Brief 125: the full-year run takes the outside film from the wind and rain; this estimate keeps ISO's fixed one.
      notes: [...r.notes, 'Surfaces give and lose heat at ISO\'s fixed rates here, with a sky 11 °C below the air; the full-year run and EnergyPlus work them out from the wind, rain, the sky and each surface\'s temperature, so old, single-glazed or uninsulated fabric at a sheltered site can read lower there.',
        // Brief 138: stated, not used here (not_modelled).
        ...(doc.interzone_air?.length ? ['Air between rooms (doors, grilles, open-plan links, stated transfers) is not in this estimate yet; the full-year run and EnergyPlus carry it.'] : [])],
    },
  }
}
