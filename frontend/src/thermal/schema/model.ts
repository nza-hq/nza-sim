/**
 * The Simulate v2 model document (Brief 102 Part 1): the one thing that crosses between any UI, the engine and
 * storage (CLAUDE.md rule 4, restated for v2).
 *
 * Shapes follow the design note's "Engine data contract" (Notion 418d645e-05cc-811e-ad6b-fa8846f12148, Rev A):
 * zones, surfaces, system groups, profiles, weather. Where today's single-zone engine reads a field the note's shape
 * does not name, the field is added to the nearest concept the note already has, and listed in
 * docs/audit/102/01_model_document.md "Fields added to the note's shapes", so the review can rule on each one.
 *
 * Strictness: every object is `.strict()` (an unknown key is an error, never silently stored and hashed). Numbers
 * must be finite. Enumerations are closed only where the engine's own vocabulary is closed and known; elsewhere a
 * string is accepted and the engine stays the judge, so a valid project is never refused by the schema.
 */
import { z } from 'zod'
import { EnergyInputs } from './energy'

const finite = z.number().finite()
const nonNeg = finite.nonnegative()
const fraction = finite.min(0).max(1)
const id = z.string().min(1)

export const FACADES = ['north', 'east', 'south', 'west'] as const
export const Facade = z.enum(FACADES)

/** 24 hourly fractions. */
const Day24 = z.array(finite).length(24)

/** The nza-sim schedule shape (daily by day type, monthly, exceptions). */
export const Schedule = z
  .object({
    weekday: Day24,
    saturday: Day24,
    sunday: Day24,
    monthly_multipliers: z.array(finite).length(12).optional(),
    exceptions: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .strict()

/** A magnitude with its unit, as gains profiles carry them (`{ value, unit }`). */
const Magnitude = z.object({ value: finite, unit: z.string().min(1) }).strict()

// ─── Profiles ───────────────────────────────────────────────────────────────────────────────────

const ProfileBase = {
  id,
  label: z.string().optional(),
  schedule: Schedule.optional(),
}

export const OccupancyProfile = z
  .object({
    ...ProfileBase,
    kind: z.literal('occupancy'),
    occupancy_rate: finite.optional(),
    density: z.object({ value: finite, basis: z.string().min(1) }).strict(),
    sensible_w_per_person: finite.optional(),
    latent_w_per_person: finite.optional(),
    /** Schema 2.3 (Brief 105 Part 1): the share of the sensible gain given off as long-wave radiation. Null until stated. */
    radiant_fraction: fraction.nullable(),
    /**
     * Schema 2.8 (Brief 112): the hot water these people use, litres a day, per person present at full occupancy (or per
     * m² of the zones that refer to the profile). Demand, so it sits with the space (Linzie 16 Nov: "Spaces is demand,
     * Systems is energy"); the heater and its temperatures are `services.dhw`. Null: no hot water.
     */
    dhw: z
      .object({ basis: z.enum(['per_person', 'per_m2']), litres_per_day: nonNeg })
      .strict()
      .nullable()
      .default(null),
  })
  .strict()

const GainProfileFields = {
  ...ProfileBase,
  area_share: finite.optional(),
  gain_fraction: finite.optional(),
  relationship_to_occupancy: z.string().optional(),
  /** Minutes lighting stays on after occupants leave. Set in the UI; today's engine does not read it (carried, not lost). */
  spill_minutes: nonNeg.optional(),
  magnitude: Magnitude.optional(),
  active: Magnitude.optional(),
  baseload: Magnitude.optional(),
  standby_factor: finite.optional(),
  daylight_factor: finite.optional(),
  /** Schema 2.3 (Brief 105 Part 1): the share of the heat gain given off as long-wave radiation. Null until stated. */
  radiant_fraction: fraction.nullable(),
}
export const LightingProfile = z
  .object({
    ...GainProfileFields,
    kind: z.literal('lighting'),
    /**
     * Schema 2.8 (Brief 112): the light the space needs while lit, lux. Demand; the W/m² comes from the lighting
     * system's efficacy, worked out only by `lightingWm2` (thermal/engine/lighting.ts) and never stored. A profile
     * states either `lux` or `magnitude` (a W/m² stated directly, not from lux), not both.
     */
    lux: nonNeg.nullable().default(null),
  })
  .strict()
export const EquipmentProfile = z.object({ ...GainProfileFields, kind: z.literal('equipment') }).strict()
export const AuxiliaryProfile = z.object({ ...GainProfileFields, kind: z.literal('auxiliary') }).strict()

/** A named on/off (or fractional) schedule that systems and openings refer to by id (`control_schedule_ref`). */
export const ScheduleProfile = z
  .object({
    id,
    kind: z.literal('schedule'),
    label: z.string().optional(),
    /** Brief 115: what the editor offers it as (recorded for lists; the engine reads a schedule the same way for all). */
    purpose: z.enum(['window_opening', 'availability']).nullable().default(null),
    day_types: z.object({ weekday: Day24, saturday: Day24, sunday: Day24 }).strict(),
  })
  .strict()

/**
 * Schema 2.11 (Brief 115): a named temperature for each hour, °C, by day type (weekday / saturday / sunday, index i the
 * hour from i:00). A window that opens by temperature may open above one (`open_above_ref`) instead of one fixed
 * `open_above_c`, so the threshold can follow the day (IES-style daily and weekly profiles).
 */
export const TemperatureProfile = z
  .object({
    id,
    kind: z.literal('temperature'),
    label: z.string().optional(),
    /** What the editor offers it as (recorded for lists). Setpoint profiles are named here; zones read them in a follow-up brief. */
    purpose: z.enum(['heating_setpoint', 'cooling_setpoint', 'window_threshold']).nullable().default(null),
    day_types: z.object({ weekday: Day24, saturday: Day24, sunday: Day24 }).strict(),
  })
  .strict()

export const Profile = z.discriminatedUnion('kind', [
  OccupancyProfile,
  LightingProfile,
  EquipmentProfile,
  AuxiliaryProfile,
  ScheduleProfile,
  TemperatureProfile,
])
export type Profile = z.infer<typeof Profile>

// ─── Library references ─────────────────────────────────────────────────────────────────────────

export const LibraryKind = z.enum(['construction', 'profile', 'system_template', 'age_band_default', 'weather'])

/**
 * A pinned library item. `version` is the sim.library_items version once the library lives in Postgres (Part 3);
 * null for an item read from today's SQLite library, which has no versions. `body_hash` is the sha256 of the
 * canonical JSON of the item as the engine received it, so the pin holds either way.
 */
export const LibraryRef = z
  .object({
    kind: LibraryKind,
    key: id,
    version: z.number().int().positive().nullable(),
    body_hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
export type LibraryRef = z.infer<typeof LibraryRef>

/** A surface's construction: a library key, plus the per-project overrides today's construction_choices carry. */
export const ConstructionRef = z
  .object({
    key: id,
    u_value_override: finite.nullable().optional(),
    g_value_override: finite.nullable().optional(),
  })
  .strict()

// ─── Surfaces ───────────────────────────────────────────────────────────────────────────────────

/**
 * Schema 2.11 (Brief 115): how a window opens. The effective area is worked out in one place
 * (thermal/engine/airflow.ts `windowEffectiveArea`, Rule 11).
 */
export const WINDOW_STYLES = ['side_hung', 'top_hung', 'bottom_hung', 'centre_pivot', 'sliding', 'louvre'] as const

/**
 * An opening in a wall surface: a permanent vent (always open) or an operable opening (controlled).
 *
 * Schema 2.11 (Brief 115), read only when `building.air.method` is 'weather_driven':
 * - A permanent vent states `height_m`, its centre's height above the zone's floor. Its `flow_mode` is not used: the
 *   room's pressure balance decides which way air goes through each opening.
 * - An operable opening is a window: it sits on a glazing surface and opens the glazing area × `openable_fraction`.
 *   It states its `style`, its opening angle (`opening_angle_deg`, for hung and pivot windows), its discharge
 *   coefficient `cd`, and `sill_m` / `head_m`, the bottom and top of the opening above the zone's floor. When it opens
 *   is the zone's window entry on the control map (`controls[]`, target kind 'window').
 */
export const Opening = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('permanent_vent'),
      area_m2: nonNeg,
      cd: finite.optional(),
      flow_mode: z.string().optional(),
      height_m: nonNeg.nullable().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('operable'),
      openable_fraction: nonNeg,
      cd: finite.optional(),
      flow_mode: z.string().optional(),
      control_ref: z.string().nullable().optional(),
      style: z.enum(WINDOW_STYLES).optional(),
      opening_angle_deg: finite.min(0).max(180).nullable().optional(),
      sill_m: nonNeg.optional(),
      head_m: nonNeg.optional(),
    })
    .strict(),
])

export const Shading = z
  .object({
    overhang: z.object({ depth_m: nonNeg, offset_m: finite }).strict().optional(),
    fins: z.object({ left_depth_m: nonNeg, right_depth_m: nonNeg }).strict().optional(),
    /**
     * Dec 2026: a frame round each window on the surface (overhang, two fins and a sill of one depth, flush with the
     * window's edges), with the size of one window, so the run can shade by the sun's position (engine/shading.ts).
     */
    frame: z.object({ depth_m: nonNeg, window_width_m: finite.positive(), window_height_m: finite.positive() }).strict().optional(),
  })
  .strict()

export const SurfaceKind = z.enum(['wall', 'roof', 'ground', 'partition', 'floor', 'ceiling', 'glazing', 'internal_mass'])

/** Kinds that may join two zones (Brief 104 decision 2). */
export const INTERZONE_KINDS = ['partition', 'floor', 'ceiling'] as const
const isZoneId = (b: string) => b !== 'outside' && b !== 'ground'

/**
 * A surface. Its construction's layers run from the zone_b side (first, "outside") to the zone_a side (last, "inside").
 *
 * Schema 2.2 (Brief 104 decisions 2 and 3):
 * - **Interzone.** A `partition`, `floor` or `ceiling` whose zone_b is another zone is one surface with two inside
 *   faces: its last layer faces zone_a and its first faces zone_b. It is listed by both zones, and only by them.
 *   `kind` and `tilt_deg` are from zone_a's side. A `floor` is zone_a's floor and zone_b's ceiling (tilt 180). A
 *   `ceiling` is zone_a's ceiling and zone_b's floor (tilt 0).
 * - **Internal mass.** `internal_mass` has zone_b equal to zone_a, so both faces are in that zone. Its area is one
 *   face's area. `faces_up` says whether it lies flat with its zone_a face up, taking the sun's beam like a floor
 *   (tilt 180, its other face down), or stands upright (tilt 90).
 */
export const Surface = z
  .object({
    id,
    kind: SurfaceKind,
    zone_a: id,
    /** Another zone's id (interzone; zone_a itself for internal mass), or the outside, or the ground. */
    zone_b: z.union([z.literal('outside'), z.literal('ground'), id]),
    /** The compass label today's engine works by (north/east/south/west before orientation); null for roof and ground. */
    facade: Facade.nullable(),
    area_m2: nonNeg,
    /** True azimuth of the outward normal, degrees clockwise from north (facade base + building orientation). */
    azimuth_deg: finite.min(0).lt(360).nullable(),
    tilt_deg: finite.min(0).max(180),
    construction_ref: ConstructionRef,
    g_value: finite.nullable(),
    /** Glazing only: the window-to-wall ratio of its host wall (the note's "WWR per edge"). */
    wwr: finite.min(0).max(1).optional(),
    /** Glazing only: how many windows the WWR is split into across the facade, on each storey (as the 3D viewer draws them). */
    window_count: z.number().int().nonnegative().optional(),
    /** Glazing only. */
    shading: Shading.optional(),
    /** Walls carry the vents and openings in them. */
    openings: z.array(Opening),
    /**
     * Schema 2.1 (Brief 103 Part 2): outside-face short-wave absorptance, 0 to 1. Required on walls and roofs facing
     * outside; null on glazing, ground and internal surfaces. Today's engine hard-codes 0.6 (walls) and 0.7 (roofs).
     */
    solar_absorptance: finite.min(0).max(1).nullable(),
    /** Schema 2.1: outside-face long-wave emissivity, 0 to 1, on outside walls, roofs and glazing (ISO 52016-1 sky exchange); null otherwise. */
    thermal_emissivity: finite.min(0).max(1).nullable(),
    /** Schema 2.1: glazing only, the frame's share of the opening area, 0 to <1 (today's engine: 0.20); null otherwise. */
    frame_fraction: finite.min(0).lt(1).nullable(),
    /**
     * Schema 2.2 (Brief 104 Part 1b): inside-face short-wave absorptance, above 0 and at most 1, on every opaque
     * surface; null on glazing. Solar inside a zone goes to each face in proportion to area × this value; the rest is
     * reflected and spread again, and some leaves through the windows. Today's EnergyPlus path states none, so
     * EnergyPlus's default 0.7 applies; today's instant engine has no inside distribution (every face takes all).
     */
    inside_solar_absorptance: finite.gt(0).max(1).nullable(),
    /**
     * Schema 2.2: the other inside face's short-wave absorptance (zone_b's face of an interzone surface, the first-layer
     * face of internal mass); null on every other surface.
     */
    inside_solar_absorptance_b: finite.gt(0).max(1).nullable(),
    /** Schema 2.2: internal mass only. True: flat, zone_a face up (takes the beam). False: upright. Null otherwise. */
    faces_up: z.boolean().nullable(),
    /**
     * Schema 2.12 (Brief 124 D3, Linzie 17 Nov): a finish on zone_a's inside face (carpet on a floor, a suspended
     * ceiling under a slab or roof), a library construction whose layers are added on that face, inside the structure.
     * A stated U stays the structure's; the finish adds its resistance. Absent or null: none (a hard floor, an exposed
     * soffit). Not on glazing.
     */
    inside_finish: z.object({ key: id }).strict().nullable().optional(),
    /** Schema 2.12: the same on zone_b's face, for a surface between zones or internal mass only. */
    inside_finish_b: z.object({ key: id }).strict().nullable().optional(),
  })
  .strict()
export type Surface = z.infer<typeof Surface>

// ─── Zones ──────────────────────────────────────────────────────────────────────────────────────

/** Mechanical ventilation serving a zone. `legacy_v25` keeps the fields today's engine still falls back to. */
export const Ventilation = z
  .object({
    id,
    label: z.string().optional(),
    kind: z.enum(['mvhr', 'mev', 'natural', 'none']),
    enabled: z.boolean(),
    share_pct: finite.nullable().optional(),
    flow_rate: finite.nullable().optional(),
    flow_rate_basis: z.string().nullable().optional(),
    sfp_w_per_l_s: finite.nullable().optional(),
    recovery_sensible_pct: finite.nullable().optional(),
    recovery_latent_pct: finite.nullable().optional(),
    summer_bypass: z.boolean().nullable().optional(),
    /**
     * Brief 128 (3 Dec 2026): with `summer_bypass: true`, both required. The bypass opens (supply air is outdoor air, no
     * recovery) when the room's air is above `bypass_above_c`, the outdoor air is cooler than the room and not below
     * `bypass_outdoor_min_c`; otherwise the stated recovery. °C. Optional: older documents state no bypass.
     */
    bypass_above_c: finite.nullable().optional(),
    bypass_outdoor_min_c: finite.nullable().optional(),
    defrost_penalty_kwh: finite.nullable().optional(),
    control_mechanism: z.string().nullable().optional(),
    control_schedule_ref: z.string().nullable().optional(),
    /**
     * Schema 2.10 (Brief 114): how the fans are told to run. 'continuous': every hour (`control_schedule_ref` left
     * empty or 'always_on'). 'schedule': the fraction of each hour in its `control_schedule_ref` schedule. 'demand'
     * (CO₂ or presence): inside the hours `control_schedule_ref` gives (a schedule, or 'always_on'), the flow follows
     * the people in the zone, each hour's share of its occupancy profile's people, never below `demand_min_fraction`;
     * outside them the fans are off (review F1). Null: not stated, so the schedule decides, as before 2.10.
     */
    runs: z.enum(['continuous', 'schedule', 'demand']).nullable().default(null),
    /** Schema 2.10: with `runs: 'demand'` only, and required for it: the least share of the flow, 0 to 1. */
    demand_min_fraction: fraction.nullable().default(null),
    /**
     * Brief 134 (optional, no version bump): the fans. Design power from pressure and efficiency (fan × motor × drive),
     * SFP = Δp/η, in place of `sfp_w_per_l_s` (state one). `pressure_pa` and `total_efficiency` are the SUPPLY fan of
     * an MVHR, or the one fan of an extract-only system; an MVHR also states its EXTRACT fan's `extract_pressure_pa`
     * and `extract_total_efficiency`, and its SFP is the two added (review M3: one figure for both would halve it). `part_load`: the fan power at part flow on
     * demand (engine/fans.ts PART_LOAD); null or absent: in proportion to the flow, as before. `static_fraction`: with
     * 'affinity', the duct static-pressure setpoint as a share of the design pressure (0: the cube law).
     */
    fan: z
      .object({
        pressure_pa: finite.nullable(),
        total_efficiency: finite.nullable(),
        extract_pressure_pa: finite.nullable().optional(),
        extract_total_efficiency: finite.nullable().optional(),
        part_load: z.enum(['affinity', 'energyplus_vav', 'ashrae_90_1']).nullable(),
        static_fraction: finite.nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * Brief 134 (optional): with `runs: 'demand'`, the flow follows a steady-state CO₂ balance of the people present,
     * q = N·G / (C_set − C_out), between `demand_min_fraction` and the design flow, in place of the people's share.
     */
    demand_co2: z
      .object({ setpoint_ppm: finite.nullable(), outdoor_ppm: finite.nullable(), l_s_per_person: finite.nullable() })
      .strict()
      .nullable()
      .optional(),
    legacy_v25: z
      .object({
        name: z.string().optional(),
        library_id: z.string().optional(),
        enabled: z.boolean().optional(),
        hre_enabled: z.boolean().optional(),
        flow_l_s: finite.optional(),
        sfp_w_per_l_s: finite.optional(),
        hre: finite.optional(),
        hours: finite.optional(),
        schedule_ref: z.string().optional(),
        summer_bypass: z.boolean().optional(),
      })
      .strict()
      .nullable(),
  })
  .strict()

/**
 * Schema 2.4 (Brief 108): a terminal unit in the zone: radiators, underfloor, fan coils, VRF indoor units, electric
 * heaters. Its output caps the heat the zone can receive. A wet emitter is rated (EN 442) and re-rated at its heating
 * system's design flow and return; a VRF indoor unit or electric heater has a fixed output. Nothing is defaulted: the
 * engine refuses a missing value, naming it (Rules 2 and 3).
 */
export const EMITTER_KINDS = ['radiator', 'underfloor', 'fan_coil', 'vrf_indoor', 'electric', 'other'] as const
export const FIXED_OUTPUT_KINDS: readonly string[] = ['vrf_indoor', 'electric']
/** Schema 2.7 (Brief 119): the kinds that can cool a room (a fan coil, a VRF indoor unit, or another stated unit). */
export const COOLING_KINDS: readonly string[] = ['fan_coil', 'vrf_indoor', 'other']
/** Schema 2.7 (Brief 119): where an emitter's rated figures come from, a published catalogue's item (thermal/catalogue). */
export const CatalogueRef = z.object({ catalogue: z.string().min(1), item: z.string().min(1) }).strict()
export type CatalogueRef = z.infer<typeof CatalogueRef>
export const Emitter = z
  .object({
    id,
    label: z.string().optional(),
    kind: z.enum(EMITTER_KINDS),
    count: nonNeg.nullable(),
    /** Output of one unit at its rating (wet) or its fixed output (VRF indoor, electric), W. */
    rated_output_w: nonNeg.nullable(),
    /** Share of the heat given to the room's surfaces rather than its air, 0 to 1. */
    radiant_fraction: finite.nullable(),
    /** The heating system group that feeds it (wet kinds); null for a fixed-output unit. */
    system_group_id: id.nullable(),
    rated_flow_c: finite.nullable(),
    rated_return_c: finite.nullable(),
    rated_room_c: finite.nullable(),
    /** EN 442 exponent n (about 1.3 panel radiators, 1.1 underfloor, 1.0 fan coils). */
    exponent_n: finite.nullable(),
    /**
     * Schema 2.5 (Brief 109): underfloor heating only, and required for it: the floor (or ground) surface its pipes are
     * in, and the layer whose inside face they run along (layers counted from the surface's first, zone_b or outside,
     * layer, 0-based; EnergyPlus's "thermal source present after layer number" is this plus 1). Null for every other kind.
     * Left out reads as null (not stated), so an emitter written before 2.5 still reads; nothing is filled.
     */
    source_surface_id: id.nullable().default(null),
    source_layer_index: z.number().int().nonnegative().nullable().default(null),
    /**
     * Schema 2.7 (Brief 119). `heats`: whether the unit heats the room. Every emitter before 2.7 was a heating emitter,
     * so left out reads as true (the meaning 2.6 had, not a value filled in). False only for a unit that cools and
     * does not heat; its heating fields are then left empty.
     */
    heats: z.boolean().default(true),
    /**
     * One unit's sensible cooling, W, held fixed (not re-rated), as EnergyPlus's LimitCapacity takes it; null: the unit
     * does not cool. Only the cooling kinds. A zone whose units state any cooling has its cooling limited to their sum.
     */
    cooling_output_w: nonNeg.nullable().default(null),
    /** The catalogue item its rated figures were taken from, or null (typed in). The run checks the figures against it. */
    catalogue_ref: CatalogueRef.nullable().default(null),
  })
  .strict()
export type Emitter = z.infer<typeof Emitter>

/**
 * Brief 137 (optional; no schema bump): the room's daylight geometry, for a lighting system that dims to daylight
 * (`system_groups[].daylight_control`). Read only by thermal/engine/daylight.ts. A side-lit room: its window wall is the
 * listed outside glazing (one way facing), its glass spread as one band between `sill_m` and `head_m` above the floor;
 * the reference points (as EnergyPlus's Daylighting:ReferencePoint) lie on the room's centre line `depth_m` from the
 * window wall at `working_plane_m`, each controlling `fraction` of the lighting. `obstruction_deg`: a long obstruction
 * opposite, its top seen at that angle above the horizontal (0: none). `visible_transmittance`: stated, or the glazing's
 * g × a stated light-to-solar-gain ratio. `maintenance_factor`: the share of light the dirt on the glass lets through
 * (1: clean). Nothing is filled: absent means no daylight geometry.
 */
export const ZoneDaylight = z
  .object({
    window_surface_ids: z.array(id).min(1),
    depth_m: finite.positive(),
    sill_m: nonNeg,
    head_m: finite.positive(),
    working_plane_m: nonNeg,
    obstruction_deg: finite.min(0).lt(90),
    reflectance: z.object({ floor: fraction, walls: fraction, ceiling: fraction }).strict(),
    ground_reflectance: fraction,
    visible_transmittance: z.union([z.object({ stated: fraction }).strict(), z.object({ light_to_solar_gain: finite.positive() }).strict()]),
    maintenance_factor: fraction,
    reference_points: z.array(z.object({ depth_m: finite.positive(), fraction }).strict()).min(1),
  })
  .strict()
export type ZoneDaylight = z.infer<typeof ZoneDaylight>

/**
 * Brief 135 (optional, no schema bump): the room's moisture balance (engine/moisture.ts). Absent: no moisture balance,
 * today's numbers. `people_activity` names a row of the engine's ASHRAE table when the occupancy profile states no
 * `latent_w_per_person`; `sources` other moisture (g/h on a schedule, null: always); `capacitance_multiplier` EnergyPlus's
 * humidity capacity multiplier (null: 1, its default); `dehumidify` in the cooling hours, `humidify` in the heating hours;
 * `cooling_coil_supply_c` the coil's leaving air temperature (the coil dries the air while cooling; null: it does not).
 */
export const ZoneMoisture = z
  .object({
    people_activity: z.string().min(1).nullable().default(null),
    sources: z.array(z.object({ id, label: z.string().optional(), g_per_h: nonNeg, schedule_ref: z.string().nullable().default(null) }).strict()).default([]),
    capacitance_multiplier: finite.nullable().default(null),
    dehumidify: z
      .discriminatedUnion('control', [
        z.object({ control: z.literal('max_rh'), max_rh_pct: finite }).strict(),
        z.object({ control: z.literal('max_w'), max_w_kg_per_kg: finite }).strict(),
        z.object({ control: z.literal('shr'), shr: finite }).strict(),
        z.object({ control: z.literal('adp'), apparatus_dew_point_c: finite, bypass_factor: finite }).strict(),
      ])
      .nullable()
      .default(null),
    humidify: z.object({ min_rh_pct: finite }).strict().nullable().default(null),
    /** The cooling coil's supply (leaving) air temperature, °C: while cooled, the supply air is at most saturated at it. */
    cooling_coil_supply_c: finite.nullable().default(null),
  })
  .strict()
export type ZoneMoisture = z.infer<typeof ZoneMoisture>

export const Zone = z
  .object({
    id,
    name: z.string(),
    /** Lowest storey the zone occupies (0 = ground). */
    floor: z.number().int(),
    /** How many storeys the zone spans: 1 for a drawn room group; the whole box for today's single-zone model. */
    storeys: z.number().int().positive(),
    /** Floor polygon in local metres, x east-ish along the north facade, y across; closed implicitly. */
    polygon: z.array(z.tuple([finite, finite])).min(3),
    /** Floor area over all storeys the zone spans. */
    area_m2: nonNeg,
    /** Storey height. */
    height_m: finite.positive(),
    use_type: z.string().min(1),
    /**
     * Rooms in the zone (hotel bedrooms), for per-room occupancy. Schema 2.3: may be a share (not a whole number) when
     * a building's count is divided among zones, as the per-storey converter divides it.
     */
    rooms: nonNeg.nullable(),
    profile_refs: z
      .object({
        occupancy: id.nullable(),
        lighting: z.array(id),
        equipment: z.array(id),
        auxiliary: z.array(id),
      })
      .strict(),
    setpoints: z
      .object({
        heat_c: finite.nullable(),
        cool_c: finite.nullable(),
        setback_c: finite.nullable(),
        hours_ref: z.string().nullable(),
        /**
         * Brief 121: the heating setpoint each hour from a temperature profile (in every hour; the profile carries any
         * setback, so setback_c is empty). heat_c stays the in-use setpoint (emitter rating, design heat loss) and must
         * be the profile's highest value.
         */
        heat_ref: id.nullable().default(null),
        /** Brief 121: the cooling setpoint each hour from a temperature profile (cooling still only in hours_ref's hours); cool_c its lowest value. */
        cool_ref: id.nullable().default(null),
        /** Today's `control_strategy` ('active_setpoint' or free running). */
        control_strategy: z.string().nullable(),
      })
      .strict(),
    ventilation: z.array(Ventilation),
    infiltration_q50: finite.nullable(),
    /** The legacy direct air-change rate the engine still reads when q50 is absent. */
    infiltration_ach: finite.nullable(),
    /**
     * Schema 2.1 (Brief 103 Part 2): heat capacity of the zone's internal mass (furniture, partitions, contents) per
     * m² of floor, J/K·m². Today's engine hard-codes 250,000 (instantCalc.js internal_mass_J_per_K_per_m2).
     */
    internal_heat_capacity_j_per_k_m2: nonNeg,
    surfaces: z.array(id).min(1, 'a zone must have at least one surface'),
    /** Schema 2.4 (Brief 108): the zone's terminal units. Empty: heating is not limited (ideal loads). */
    emitters: z.array(Emitter),
    /**
     * Schema 2.6 (Brief 117): the zone's internal temperature for the design heat loss, °C, or 'follow_heat_c' (its
     * heating setpoint). Null: not stated; the design heat loss then names it. An unheated zone states the temperature
     * it is taken to sit at, for the heat lost to it from the rooms next to it. Left out reads as null; nothing is filled.
     */
    design_internal_c: z.union([finite, z.literal('follow_heat_c')]).nullable().default(null),
    /**
     * Brief 123 P4: 'unconditioned', a space nothing heats or cools (a ventilated loft under a cold roof). It floats:
     * no setpoints, emitters, ventilation entries, profile references, systems or controls (Rule 8: absent, refused if
     * present). Its air is its own `infiltration_ach`; its floor area is not the building's. Left out: 'conditioned'.
     */
    conditioning: z.enum(['conditioned', 'unconditioned']).default('conditioned'),
    /** Brief 123: what the unconditioned space is ('ventilated_loft'); null for a conditioned zone. */
    unconditioned_kind: z.enum(['ventilated_loft']).nullable().default(null),
    /** Brief 137: the room's daylight geometry (optional). */
    daylight: ZoneDaylight.optional(),
    /** Brief 135: the room's moisture balance; absent: none (today's numbers). */
    moisture: ZoneMoisture.optional(),
  })
  .strict()
export type Zone = z.infer<typeof Zone>

// ─── Systems ────────────────────────────────────────────────────────────────────────────────────

export const SERVICES = ['heating', 'cooling', 'dhw', 'lighting', 'small_power', 'auxiliary'] as const

/**
 * Schema 2.10 (Brief 114, Linzie 16 Nov 00:57): the pumps of a heating, cooling or hot water system.
 * - `power`: the pumps' rated electrical power: W; or W per kW of the system (its `capacity_kw`, or with none its
 *   busiest hour's heat, stated in the results); or W per m² of the floor it serves (the NCM's pump power density,
 *   NCM Modelling Guide 2021 Table 14, at its share of each zone).
 * - `speed`: 'fixed' draws its rated power whenever it runs; 'variable' (an inverter) draws its rated power × a stated
 *   part-load curve on the hour's load (thermal/engine/pumps.ts).
 * - `runs`: 'continuous', every hour of the system's season (Linzie 16 Nov 23:11, card: "Only the heating or cooling
 *   season", not all year); 'with_demand', the hours its load is above zero; 'schedule', the fraction of each hour in
 *   `schedule_ref`.
 * - `season_months`: for 'continuous', the months of the season (1–12), as stated. Null: the months in which the
 *   system has any load, shown in the results as worked out from the load.
 * - `default_from`: when "Use defaults" filled the figures, the named source they came from; null once edited.
 * Pump energy is electricity, at "+ Systems"; the pumps' heat into the water is not counted (stated).
 */
export const PUMP_SERVICES: readonly string[] = ['heating', 'cooling', 'dhw']
export const Pumps = z
  .object({
    power: z.union([z.object({ w: nonNeg }).strict(), z.object({ w_per_kw_capacity: nonNeg }).strict(), z.object({ w_per_m2: nonNeg }).strict()]),
    speed: z.enum(['fixed', 'variable']),
    runs: z.enum(['continuous', 'with_demand', 'schedule']),
    schedule_ref: id.nullable().default(null),
    season_months: z.array(z.number().int().min(1).max(12)).min(1).nullable().default(null),
    default_from: z.string().min(1).nullable().default(null),
  })
  .strict()
export type Pumps = z.infer<typeof Pumps>

/**
 * Brief 137 (optional; no schema bump): a lighting system's daylight control, EnergyPlus Daylighting:Controls' fields.
 * `kind`: 'on_off' (off when the daylight meets the setpoint), 'continuous' (dims to `min_light_fraction` of its light
 * at `min_power_fraction` of its power, and stays there), 'continuous_off' (as continuous, then off), 'stepped' (`steps`
 * equal steps, excluding off). `setpoint`: a stated illuminance, or 'space_lux', the lux the space's lighting profile
 * states. Absent or null: no daylight control.
 */
export const DaylightControl = z
  .object({
    kind: z.enum(['on_off', 'continuous', 'continuous_off', 'stepped']),
    setpoint: z.union([z.object({ lux: finite.positive() }).strict(), z.literal('space_lux')]),
    min_power_fraction: fraction.nullable().optional(),
    min_light_fraction: fraction.nullable().optional(),
    steps: z.number().int().positive().nullable().optional(),
  })
  .strict()
export type DaylightControl = z.infer<typeof DaylightControl>

/**
 * Brief 132: where a hot water store or a run of pipe loses its heat. 'zone': in that room (a heat gain to it, worked out
 * each step at the room's air temperature); 'fixed': an unheated space held at a stated temperature; 'outdoor': the
 * outdoor air, hour by hour. Only a loss in a zone warms a room.
 */
export const LossLocation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('zone'), zone_id: id }).strict(),
  z.object({ kind: z.literal('fixed'), ambient_c: finite }).strict(),
  z.object({ kind: z.literal('outdoor') }).strict(),
])
export type LossLocation = z.infer<typeof LossLocation>

/**
 * Brief 132: a hot water store's standing loss (engine/distribution.ts). `loss`: the declared standing loss, kWh in 24 h
 * (BS EN 12897:2016, the ErP label's figure, measured at 65 °C in 20 °C air); or its heat loss coefficient UA, W/K; or
 * its insulation (area, thickness, conductivity) as a flat layer with BS EN ISO 6946's 0.13 m²K/W surface resistance.
 * The store is at `services.dhw.storage_setpoint_c` all year. Hot water systems only.
 */
export const StoreLoss = z
  .object({
    loss: z.union([
      z.object({ declared_kwh_per_24h: nonNeg }).strict(),
      z.object({ ua_w_per_k: nonNeg }).strict(),
      z.object({ area_m2: nonNeg, insulation_mm: finite.positive(), conductivity_w_mk: finite.positive() }).strict(),
    ]),
    location: LossLocation,
    default_from: z.string().min(1).nullable().default(null),
  })
  .strict()
export type StoreLoss = z.infer<typeof StoreLoss>

/**
 * Brief 132: one run of a heating or hot water system's pipework (engine/distribution.ts). `length` in metres, or metres
 * per m² of its zone's floor (zone location only). `water_c`: the run's mean water temperature. `loss`: the linear heat
 * loss coefficient stated, W per metre per kelvin; or the pipe and its insulation, worked out by BS EN ISO 12241
 * (cylindrical conduction and the outer surface film, the method BS 5422 is calculated with). Hot while `runs` says:
 * 'continuous' every hour of its season, or 'schedule' the fraction of each hour in `schedule_ref`; `season_months`
 * (1–12), null for all year. A heating system's run hot continuously must state its months (review M2: it follows the
 * heating season, as the system's pumps do; the engine refuses it without them).
 */
export const PipeRun = z
  .object({
    id,
    label: z.string().optional(),
    location: LossLocation,
    length: z.union([z.object({ m: nonNeg }).strict(), z.object({ m_per_m2: nonNeg }).strict()]),
    water_c: finite,
    loss: z.union([
      z.object({ w_per_m_k: nonNeg }).strict(),
      z.object({ outside_diameter_mm: finite.positive(), insulation_mm: nonNeg, conductivity_w_mk: finite.positive(), emissivity: finite.min(0).max(1) }).strict(),
    ]),
    runs: z.enum(['continuous', 'schedule']),
    schedule_ref: id.nullable().default(null),
    season_months: z.array(z.number().int().min(1).max(12)).min(1).nullable().default(null),
    default_from: z.string().min(1).nullable().default(null),
  })
  .strict()
export type PipeRun = z.infer<typeof PipeRun>

/**
 * Optional (Brief 130, no schema bump): a heat pump's or chiller's performance curve, in place of one fixed SCOP / SEER.
 * Worked out in thermal/engine/plantCurves.ts (its header gives the sources). Heating and cooling systems only.
 * - 'heat_pump' (heating, source ambient_air or ambient_ground): `points` (rated points as in manufacturer data / BS EN
 *   14511: source and flow temperature, COP, heat output kW; a full grid, bilinear) or a named `library` curve (COP
 *   only; the system's capacity_kw is its output). Flow temperature: `flow_curve` (weather compensation, linear between
 *   two outdoor points), else the system's design_flow_c. Source: outdoor air, or the stated `source_c` (ground / water).
 * - 'chiller' (cooling: chiller, VRF, split): `points` of outdoor dry bulb, EER and cooling output kW.
 * `delivers_to` sets the BS EN 14825 part-load formula; `min_modulation_ratio` the lowest continuous output (1 = on/off);
 * `cd` the degradation coefficient (null: BS EN 14825's default for `delivers_to`, labelled).
 */
export const HEAT_PUMP_LIBRARY = ['ruhnau2019_ashp', 'ruhnau2019_gshp', 'ruhnau2019_wshp'] as const
const PartLoad = { delivers_to: z.enum(['water', 'air']), min_modulation_ratio: finite, cd: finite.nullable().default(null) }
export const PlantPerformance = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('heat_pump'),
    points: z.array(z.object({ source_c: finite, flow_c: finite, cop: finite, capacity_kw: finite }).strict()).min(1).nullable().default(null),
    library: z.enum(HEAT_PUMP_LIBRARY).nullable().default(null),
    flow_curve: z.object({ outdoor_lo_c: finite, flow_at_lo_c: finite, outdoor_hi_c: finite, flow_at_hi_c: finite }).strict().nullable().default(null),
    source_c: finite.nullable().default(null),
    ...PartLoad,
  }).strict(),
  z.object({
    kind: z.literal('chiller'),
    points: z.array(z.object({ outdoor_c: finite, eer: finite, capacity_kw: finite }).strict()).min(1),
    ...PartLoad,
  }).strict(),
])
export type PlantPerformance = z.infer<typeof PlantPerformance>

/** One installed system serving a service over a set of zones, with its share of that service's demand. */
export const SystemGroup = z
  .object({
    id,
    service: z.enum(SERVICES),
    label: z.string().optional(),
    zones: z.array(id).min(1),
    enabled: z.boolean(),
    share_pct: finite,
    /** Fuel / energy source: gas, electricity, ambient_air, … */
    source: z.string().nullable(),
    /** SCOP / SEER / η as a number (heating, cooling, dhw); null for lighting, small power, auxiliary. */
    efficiency_metric: finite.nullable(),
    control_mechanism: z.string().nullable().optional(),
    control_schedule_ref: z.string().nullable().optional(),
    control_factor: finite.nullable().optional(),
    /**
     * The system's output, kW. Brief 120: on a heating or cooling system, a limit: in any hour the zones it serves draw
     * at most this from it (its share of each). On a hot water system, its water heater's output (with
     * `storage_litres`, the store it refills). Null or absent: not limited. Not used on other services.
     */
    capacity_kw: finite.nullable().optional(),
    /**
     * Schema 2.9 (Brief 120, Linzie 16 Nov 19:19): a hot water system's stored hot water, litres, at the store
     * temperature. With `capacity_kw`, the store covers what the taps draw above the heater's output and the heater
     * refills it. Null: no store stated (with a capacity, the heater alone meets each hour). Hot water only.
     */
    storage_litres: nonNeg.nullable().default(null),
    /**
     * Schema 2.9 (Brief 120): a heating system that also heats the water of this hot water system, first (a system
     * boiler with a priority valve): each hour its rooms get its capacity less that hot water. Null: no hot water on it.
     */
    dhw_priority_group_id: id.nullable().default(null),
    /** A library system template, when the system was chosen from one. */
    template_ref: z.string().nullable().optional(),
    /** Schema 2.4 (Brief 108): a wet heating system's design flow and return, °C, at which its emitters are rated. */
    design_flow_c: finite.nullable().optional(),
    design_return_c: finite.nullable().optional(),
    /** Schema 2.8 (Brief 112): a lighting system's luminaires, W/m² for each 100 lux delivered. Lighting only. */
    efficacy_w_m2_per_100lux: nonNeg.nullable().default(null),
    /** Schema 2.10 (Brief 114): the system's pumps; heating, cooling and hot water only. Null: none stated. */
    pumps: Pumps.nullable().default(null),
    /** Brief 137: a lighting system's daylight control (optional; lighting only). */
    daylight_control: DaylightControl.nullable().optional(),
    /**
     * Brief 137: a lighting system's occupancy sensing, EN 15193-1:2017's occupancy dependency factor F_O, stated, 0 to 1
     * (optional; lighting only). Multiplies every lit hour; not with a profile that already follows the people.
     */
    occupancy_factor_fo: fraction.nullable().optional(),
    /** Brief 132: a hot water system's store standing loss. Absent or null: not stated (no loss modelled, as before). */
    store_loss: StoreLoss.nullable().optional(),
    /** Brief 132: a heating or hot water system's pipework runs. Absent: none stated (no loss modelled, as before). */
    pipework: z.array(PipeRun).optional(),
    /** Brief 130 (optional): a heat pump's or chiller's performance curve (PlantPerformance). Absent: the fixed efficiency_metric. */
    performance: PlantPerformance.optional(),
  })
  .strict()
export type SystemGroup = z.infer<typeof SystemGroup>

const SetpointService = z
  .object({ setpoint_mode: z.enum(['follow_comfort', 'custom']), setpoint_c: finite.nullable() })
  .strict()

/**
 * Service-level fields (CLAUDE.md "Service-level vs system-level fields", Brief 42): one value per building. Schema 2.8
 * (Brief 112): hot water use moved to the occupancy profiles (`dhw`); `services.dhw` keeps the temperatures, the load
 * shape and the pump.
 */
export const Services = z
  .object({
    heating: SetpointService,
    cooling: SetpointService,
    dhw: z
      .object({
        storage_setpoint_c: finite.nullable(),
        tap_outlet_temp_c: finite.nullable(),
        cold_supply_temp_c: finite.nullable(),
        load_shape: z.string().nullable(),
        /** DHW secondary-circulation pump, W. Moves the anchor (+2.2 EUI at 1,200 W); see the audit doc. */
        circulation_pump_w: finite.nullable(),
      })
      .strict(),
  })
  .strict()

// ─── Building, weather, document ────────────────────────────────────────────────────────────────

export const WeatherRef = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('epw'),
      station_id: z.string().nullable(),
      file_name: z.string().min(1),
      file_hash: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
  z.object({ kind: z.literal('legacy'), id: z.string().min(1) }).strict(),
])
export type WeatherRef = z.infer<typeof WeatherRef>

/** The weather file's design heating temperatures (Brief 117): the coldest 0.4 % or 1 % of the year's hours. */
export const DESIGN_FROM_WEATHER = ['heating_99_6', 'heating_99'] as const

/**
 * Schema 2.6 (Brief 117): the conditions of the design heat loss (MCS MIS 3005-D Issue 3.0 cl. 5.5.1; Linzie 16 Nov:
 * published UK sources).
 * - `outdoor`: a stated design outdoor temperature (MIS 3005-D Issue 3.0 Table 2, from CIBSE Guide A, as MCS asks), or the weather file's.
 * - `warm_up_w_per_m2`: an allowance for warming the room up after a setback, W per m² of floor; null for none.
 * - `vent_wind_m_s`: the wind speed at which permanent vents are counted; required only when a zone has vents.
 */
export const AIR_TERRAINS = ['open', 'suburban', 'urban', 'city'] as const

export const DesignConditions = z
  .object({
    outdoor: z.union([
      z.object({ stated_c: finite }).strict(),
      z.object({ from_weather: z.enum(DESIGN_FROM_WEATHER) }).strict(),
    ]),
    warm_up_w_per_m2: nonNeg.nullable(),
    vent_wind_m_s: nonNeg.nullable(),
  })
  .strict()
export type DesignConditions = z.infer<typeof DesignConditions>

export const Building = z
  .object({
    id,
    name: z.string(),
    decoded_building_key: z.string().nullable(),
    site: z
      .object({
        lat: finite.min(-90).max(90).nullable(),
        lon: finite.min(-180).max(180).nullable(),
        name: z.string().nullable(),
        exposure: z.string().nullable(),
        /**
         * Schema 2.1 (Brief 103 Part 2): the ground's boundary temperature. 'annual_mean_outdoor' is today's engine
         * (a constant equal to the EPW's annual mean dry bulb); ISO 13370 methods are later options.
         * Brief 133 (optional, no version bump): 'iso13370', ISO 13370:2017 heat transfer via the ground
         * (thermal/engine/ground.ts). `soil` a Table 7 class or stated λ and ρc; `exposed_perimeter_m` and
         * `wall_thickness_m` null to read them from the geometry; basements are refused by name (not built).
         */
        ground: z.union([
          z.object({ method: z.literal('annual_mean_outdoor') }).strict(),
          z.object({
            method: z.literal('iso13370'),
            floor_type: z.enum(['slab_on_ground', 'suspended', 'heated_basement', 'unheated_basement']),
            soil: z.union([
              z.enum(['clay_silt', 'sand_gravel', 'rock']),
              z.object({ conductivity_w_per_mk: finite.positive(), heat_capacity_j_per_m3k: finite.positive() }).strict(),
            ]),
            exposed_perimeter_m: finite.positive().nullable().default(null),
            wall_thickness_m: finite.positive().nullable().default(null),
            edge_insulation: z.object({
              orientation: z.enum(['horizontal', 'vertical']),
              width_or_depth_m: finite.positive(),
              resistance_m2k_per_w: finite.positive(),
              thickness_m: nonNeg,
            }).strict().nullable().default(null),
            suspended: z.object({
              void_height_m: nonNeg,
              void_wall_u_w_per_m2k: nonNeg,
              vent_area_per_perimeter_m2_per_m: nonNeg,
              wind_speed_m_s: nonNeg.nullable(),
              wind_shield_factor: nonNeg,
              void_ground_resistance_m2k_per_w: nonNeg,
            }).strict().nullable().default(null),
          }).strict(),
        ]),
        /**
         * Schema 2.11 (Brief 115): the terrain around the site, for the wind's profile with height (EnergyPlus's
         * terrain classes). Required by weather-driven air; null otherwise.
         */
        terrain: z.enum(AIR_TERRAINS).nullable().default(null),
      })
      .strict(),
    /**
     * Schema 2.11 (Brief 115): how air leakage and openings are worked out.
     * - 'today': today's NZA Sim, n = q50 × envelope area ÷ volume ÷ 20, and wind-only vents (air.ts). Every older
     *   document is upgraded to it, so Bridgewater stays 133.2.
     * - 'weather_driven': each room's pressure balance every step, with wind by terrain and height, stack from its own
     *   and the outdoor temperature, power-law cracks from its q50 (exponent stated), vents and windows as orifices,
     *   windows opened by the zone's window rule (thermal/engine/airflow.ts). `single_sided_turbulence`: add EN 16798-7's
     *   single-sided wind term for rooms whose open windows are all on one facade, as its own line.
     */
    air: z
      .object({
        method: z.enum(['today', 'weather_driven']),
        exponent: finite.positive().max(1).nullable(),
        single_sided_turbulence: z.boolean().nullable(),
      })
      .strict(),
    /** The box's orientation: degrees the north facade is turned clockwise from true north. */
    orientation_deg: finite,
    /** A reported gross internal area that replaces the geometric one as the EUI denominator. */
    reported_floor_area_m2: finite.positive().nullable(),
    thermal_bridging: z
      .object({
        mode: z.string().nullable(),
        multiplier: finite.nullable(),
        alpha_pct: finite.nullable(),
      })
      .strict(),
    thermal_mass: z.object({ mode: z.string().nullable(), category: z.string().nullable() }).strict(),
    /**
     * Schema 2.6 (Brief 117): the design heat loss's conditions, for sizing. Null: not stated, so no design heat loss is
     * worked out. Left out reads as null; nothing is filled.
     */
    design: DesignConditions.nullable().default(null),
    /** Building-wide opening defaults the engine still reads as fallbacks (retired by Brief 42; usually absent). */
    opening_defaults: z
      .object({ cd: finite.optional(), flow_mode: z.string().optional(), schedule: z.unknown().optional() })
      .strict(),
  })
  .strict()

/**
 * Schema 2.10 (Brief 114): the building's other electrical loads under Systems, not in any room: lifts, external
 * lighting and the like. `power_w` is the load while it runs. `runs`: 'continuous' every hour; 'schedule' the fraction
 * of each hour in `schedule_ref`; 'dusk_to_dawn' (a photocell) the hours with no daylight (the weather file's global
 * horizontal irradiance 0 for the hour), and with a `schedule_ref` too only inside it (photocell and time clock). Their
 * heat warms no room (stated). `default_from` as on pumps.
 */
export const OTHER_LOAD_KINDS = ['lift', 'external_lighting', 'other'] as const
export const OtherLoad = z
  .object({
    id,
    kind: z.enum(OTHER_LOAD_KINDS),
    label: z.string().optional(),
    power_w: nonNeg,
    runs: z.enum(['continuous', 'schedule', 'dusk_to_dawn']),
    schedule_ref: id.nullable().default(null),
    default_from: z.string().min(1).nullable().default(null),
  })
  .strict()
export type OtherLoad = z.infer<typeof OtherLoad>

/**
 * Schema 2.10 (Brief 114, shape agreed with Brief 115): how each thing in the building is told to run. One entry per
 * target. `controller` (a central BMS, a local controller, a time clock, by hand, or a photocell) is recorded and shown
 * and does not yet change any number ("Recorded, not yet used in the calculation"); it is for the meter check and BMS
 * trend logs. The figures it controls stay where they live (a zone's setpoints and hours, a system's pumps, a
 * ventilation entry's `runs`): the Controls step edits them there, so each field still has one place.
 * A `window` entry carries the window rule (Brief 115 owns the meanings and the physics; until it lands the rule is
 * recorded, not used). Its `ref` is a zone; `hours_ref` is the window's opening profile (window entries only): each hour's value, 0 to 1,
 * is how far the windows may open that hour (0 shut), × `open_fraction`; a temperature rule opens only when its
 * conditions hold, above `open_above_c` or the hour's value of the temperature profile `open_above_ref`.
 */
export const CONTROL_TARGETS = ['system', 'ventilation', 'lighting', 'window'] as const
export const CONTROLLERS = ['central_bms', 'local', 'time_clock', 'manual', 'photocell'] as const
export const ControlEntry = z
  .object({
    id,
    target: z.object({ kind: z.enum(CONTROL_TARGETS), ref: id }).strict(),
    controller: z.enum(CONTROLLERS),
    hours_ref: id.nullable().default(null),
    note: z.string().nullable().default(null),
    rule: z.enum(['temperature', 'adaptive', 'timetable']).nullable().default(null),
    open_fraction: fraction.nullable().default(null),
    open_above_ref: id.nullable().default(null),
    /** Schema 2.11 (Brief 115): a window that opens by temperature opens when the room is above this, °C, and warmer than outside. */
    open_above_c: finite.nullable().default(null),
    min_open_h: nonNeg.nullable().default(null),
    min_closed_h: nonNeg.nullable().default(null),
    operation: z.enum(['by_hand', 'automated']).nullable().default(null),
    modulation: z.object({ full_open_below_dk: finite, min_open_above_dk: finite, min_fraction: fraction }).strict().nullable().default(null),
    /**
     * Dec 2026 (BB101 school test): a window that opens by temperature stays shut while it is colder outside than this,
     * °C (a heating-season lock-out, as a BMS's outdoor limit or EnergyPlus's minimum outdoor temperature for venting).
     * Null: no outdoor limit.
     */
    open_min_outdoor_c: finite.nullable().default(null),
    adaptive_category: z.enum(['I', 'II', 'III']).nullable().default(null),
  })
  .strict()
export type ControlEntry = z.infer<typeof ControlEntry>
const WINDOW_FIELDS = ['rule', 'open_fraction', 'open_above_ref', 'open_above_c', 'min_open_h', 'min_closed_h', 'operation', 'modulation', 'open_min_outdoor_c', 'adaptive_category'] as const

/**
 * Brief 138 (optional, no version bump): an opening between two rooms that carries air. 'door', 'grille' and
 * 'open_link' carry two-way buoyancy flow (thermal/engine/interzone.ts); any may carry a stated `transfer`;
 * 'transfer' is a stated flow only. A transfer states where its air goes back to or comes from (`balance`, PR #92
 * review M2): 'returns' (the same flow comes back the other way) or 'receiver_extract' (the receiving room's extract
 * fan draws it; its make-up air then enters the source room from outdoors). The engine checks each kind's fields and
 * refuses what is missing, by path.
 */
export const INTERZONE_OPENING_KINDS = ['door', 'grille', 'open_link', 'transfer'] as const
export const InterzoneOpening = z
  .object({
    id,
    label: z.string().optional(),
    kind: z.enum(INTERZONE_OPENING_KINDS),
    zone_a: id,
    zone_b: id,
    width_m: nonNeg.nullable().optional(),
    height_m: nonNeg.nullable().optional(),
    free_area_m2: nonNeg.nullable().optional(),
    cd: finite.nullable().optional(),
    open_fraction: fraction.nullable().optional(),
    /** The share of each hour it is open: a schedule profile, or 'always_on'. */
    hours_ref: id.nullable().optional(),
    transfer: z.object({ from_zone: id, flow_ls: nonNeg, hours_ref: id, balance: z.enum(['returns', 'receiver_extract']).nullable().optional() }).strict().nullable().optional(),
  })
  .strict()
export type InterzoneOpening = z.infer<typeof InterzoneOpening>

/**
 * Brief 136 (optional, no version change): what shades the building's outside surfaces besides its own overhangs and
 * fins. Footprints are site metres, x east, y north, with the zones' polygons' origin; the zones turn by
 * `building.orientation_deg` about it, obstructions do not. Heights are above the ground (the ground floor's level).
 * - `self_shading`: the building's own zones (their floor outlines extruded) shade its outside surfaces (L-shapes,
 *   courtyards, wings). Stated, never assumed.
 * - `blocks`: neighbouring buildings or walls, opaque.
 * - `trees`: a crown as an extruded solid passing a stated share of the sun: `transmittance_summer` in
 *   `summer_months` (in leaf), `transmittance_winter` in the others.
 * Worked out in thermal/engine/obstructions.ts.
 */
const Footprint = z.array(z.tuple([finite, finite])).min(3)
const ObstructionBlock = z
  .object({ id, label: z.string().optional(), footprint: Footprint, bottom_m: nonNeg, top_m: finite.positive() })
  .strict()
  .refine((b) => b.top_m > b.bottom_m, { message: 'top_m must be above bottom_m', path: ['top_m'] })
const ObstructionTree = z
  .object({
    id, label: z.string().optional(), footprint: Footprint, bottom_m: nonNeg, top_m: finite.positive(),
    transmittance_summer: fraction, transmittance_winter: fraction,
    summer_months: z.array(z.number().int().min(1).max(12)),
  })
  .strict()
  .refine((b) => b.top_m > b.bottom_m, { message: 'top_m must be above bottom_m', path: ['top_m'] })
export const Obstructions = z
  .object({ self_shading: z.boolean(), blocks: z.array(ObstructionBlock), trees: z.array(ObstructionTree) })
  .strict()
  .superRefine((o, ctx) => {
    const ids = new Set<string>()
    ;[...o.blocks.map((b, i) => ['blocks', i, b.id] as const), ...o.trees.map((b, i) => ['trees', i, b.id] as const)].forEach(([k, i, bid]) => {
      if (ids.has(bid)) ctx.addIssue({ code: 'custom', path: [k, i, 'id'], message: `obstruction id "${bid}" is used twice` })
      ids.add(bid)
    })
  })
export type Obstructions = z.infer<typeof Obstructions>

export const SCHEMA_VERSION = '2.12' as const

export const ModelDocument = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    building: Building,
    zones: z.array(Zone).min(1),
    surfaces: z.array(Surface),
    system_groups: z.array(SystemGroup),
    services: Services,
    profiles: z.array(Profile),
    weather_ref: WeatherRef,
    library_refs: z.array(LibraryRef),
    /** Schema 2.10 (Brief 114): lifts, external lighting and other loads outside the rooms. */
    other_loads: z.array(OtherLoad).default([]),
    /** Schema 2.10 (Brief 114): the control map, one entry per controlled thing. */
    controls: z.array(ControlEntry).default([]),
    /** Brief 131: carbon factors, tariffs and solar PV (schema/energy.ts). Optional, no default: absent is today's document. */
    energy: EnergyInputs.optional(),
    /** Brief 138 (optional, no version bump): openings between rooms that carry air (doors, grilles, open-plan links, transfers). */
    interzone_air: z.array(InterzoneOpening).optional(),
    /** Brief 136: neighbours, trees and the building's own wings that shade it (optional; absent: nothing shades). */
    obstructions: Obstructions.optional(),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const zoneIds = new Set<string>()
    doc.zones.forEach((z0, i) => {
      if (zoneIds.has(z0.id)) ctx.addIssue({ code: 'custom', path: ['zones', i, 'id'], message: `zone id "${z0.id}" is used twice` })
      zoneIds.add(z0.id)
    })
    const surfaceIds = new Set<string>()
    doc.surfaces.forEach((s, i) => {
      if (surfaceIds.has(s.id)) ctx.addIssue({ code: 'custom', path: ['surfaces', i, 'id'], message: `surface id "${s.id}" is used twice` })
      surfaceIds.add(s.id)
      if (!zoneIds.has(s.zone_a)) {
        ctx.addIssue({ code: 'custom', path: ['surfaces', i, 'zone_a'], message: `surface "${s.id}" names zone "${s.zone_a}", which does not exist` })
      }
      const exteriorOpaque = (s.kind === 'wall' || s.kind === 'roof' || s.kind === 'floor') && s.zone_b === 'outside'
      if (exteriorOpaque && (s.solar_absorptance == null || s.thermal_emissivity == null)) {
        ctx.addIssue({ code: 'custom', path: ['surfaces', i], message: `surface "${s.id}" faces outside and needs solar_absorptance and thermal_emissivity` })
      }
      if (s.kind !== 'glazing' && s.inside_solar_absorptance == null) {
        ctx.addIssue({ code: 'custom', path: ['surfaces', i, 'inside_solar_absorptance'], message: `opaque surface "${s.id}" needs inside_solar_absorptance` })
      }
      if (s.kind === 'glazing' && s.inside_solar_absorptance != null) {
        ctx.addIssue({ code: 'custom', path: ['surfaces', i, 'inside_solar_absorptance'], message: `glazing "${s.id}" takes its inside optics from its U and g, not inside_solar_absorptance` })
      }
      if (s.kind === 'glazing' && (s.frame_fraction == null || s.thermal_emissivity == null)) {
        ctx.addIssue({ code: 'custom', path: ['surfaces', i], message: `glazing "${s.id}" needs frame_fraction and thermal_emissivity` })
      }
      s.openings.forEach((o, j) => {
        // Brief 115: flow_mode is today's wind-only vent formula; weather-driven air works the flow out itself (cd and height_m).
        const today = doc.building.air?.method !== 'weather_driven'
        if (o.kind === 'permanent_vent' && (o.cd == null || (today && o.flow_mode == null))) {
          ctx.addIssue({ code: 'custom', path: ['surfaces', i, 'openings', j], message: today ? `permanent vent on "${s.id}" needs cd and flow_mode` : `permanent vent on "${s.id}" needs cd` })
        }
      })
      if (isZoneId(s.zone_b) && !zoneIds.has(s.zone_b)) {
        ctx.addIssue({ code: 'custom', path: ['surfaces', i, 'zone_b'], message: `surface "${s.id}" names zone "${s.zone_b}", which does not exist` })
      }
      // Schema 2.2: interzone surfaces and internal mass.
      const issue = (message: string, at: (string | number)[] = []) => ctx.addIssue({ code: 'custom', path: ['surfaces', i, ...at], message })
      const internalMass = s.kind === 'internal_mass'
      const interzone = !internalMass && isZoneId(s.zone_b)
      if (internalMass && s.zone_b !== s.zone_a) issue(`internal mass "${s.id}" must have zone_b equal to zone_a`, ['zone_b'])
      if (interzone) {
        if (!(INTERZONE_KINDS as readonly string[]).includes(s.kind)) issue(`a ${s.kind} cannot join two zones ("${s.id}"): only ${INTERZONE_KINDS.join(', ')}`, ['kind'])
        if (s.zone_b === s.zone_a) issue(`surface "${s.id}" joins zone "${s.zone_a}" to itself: use internal_mass`, ['zone_b'])
        if (s.kind === 'floor' && s.tilt_deg !== 180) issue(`interzone floor "${s.id}" must have tilt 180 from zone_a's side`, ['tilt_deg'])
        if (s.kind === 'ceiling' && s.tilt_deg !== 0) issue(`interzone ceiling "${s.id}" must have tilt 0 from zone_a's side`, ['tilt_deg'])
      }
      if (internalMass && s.faces_up == null) issue(`internal mass "${s.id}" needs faces_up`, ['faces_up'])
      if (internalMass && s.faces_up != null && s.tilt_deg !== (s.faces_up ? 180 : 90)) issue(`internal mass "${s.id}" with faces_up ${s.faces_up} must have tilt ${s.faces_up ? 180 : 90}`, ['tilt_deg'])
      if (!internalMass && s.faces_up != null) issue(`faces_up is for internal mass only ("${s.id}")`, ['faces_up'])
      if (s.kind === 'glazing' && s.inside_finish) issue(`glazing "${s.id}" takes no inside finish`, ['inside_finish'])
      if (!internalMass && !interzone && s.inside_finish_b) issue(`inside_finish_b is for a surface between zones or internal mass only ("${s.id}")`, ['inside_finish_b'])
      if (interzone || internalMass) {
        if (s.solar_absorptance != null || s.thermal_emissivity != null || s.frame_fraction != null || s.g_value != null || s.azimuth_deg != null || s.facade != null) {
          issue(`surface "${s.id}" has no outside face: solar_absorptance, thermal_emissivity, frame_fraction, g_value, azimuth_deg and facade must be null`)
        }
        if (s.openings.length) issue(`surface "${s.id}" has no outside face to carry openings`, ['openings'])
        if (s.inside_solar_absorptance_b == null) issue(`surface "${s.id}" has two inside faces and needs inside_solar_absorptance_b`, ['inside_solar_absorptance_b'])
      } else if (s.inside_solar_absorptance_b != null) {
        issue(`surface "${s.id}" has one inside face: inside_solar_absorptance_b must be null`, ['inside_solar_absorptance_b'])
      }
    })
    // Every surface is listed by its zone_a and, when interzone, by its zone_b; by no other zone, and once.
    const listedBy = new Map<string, string[]>()
    doc.zones.forEach((z0, i) => {
      const seen = new Set<string>()
      z0.surfaces.forEach((sid, j) => {
        if (!surfaceIds.has(sid)) ctx.addIssue({ code: 'custom', path: ['zones', i, 'surfaces', j], message: `zone "${z0.id}" lists surface "${sid}", which does not exist` })
        if (seen.has(sid)) ctx.addIssue({ code: 'custom', path: ['zones', i, 'surfaces', j], message: `zone "${z0.id}" lists surface "${sid}" twice` })
        seen.add(sid)
        listedBy.set(sid, [...(listedBy.get(sid) ?? []), z0.id])
      })
    })
    doc.surfaces.forEach((s, i) => {
      const want = new Set([s.zone_a, ...(isZoneId(s.zone_b) ? [s.zone_b] : [])])
      const got = listedBy.get(s.id) ?? []
      for (const zid of want) {
        if (zoneIds.has(zid) && !got.includes(zid)) ctx.addIssue({ code: 'custom', path: ['surfaces', i], message: `surface "${s.id}" is not listed by its zone "${zid}"` })
      }
      for (const zid of got) {
        if (!want.has(zid)) ctx.addIssue({ code: 'custom', path: ['surfaces', i], message: `surface "${s.id}" is listed by zone "${zid}", which it does not face` })
      }
    })
    // Brief 123 P4: an unconditioned zone is absent from everything that conditions or occupies it (Rule 8), each named.
    const uncond = new Set(doc.zones.filter((z0) => z0.conditioning === 'unconditioned').map((z0) => z0.id))
    doc.zones.forEach((z0, i) => {
      const at = (k: (string | number)[], m: string) => ctx.addIssue({ code: 'custom', path: ['zones', i, ...k], message: m })
      if (z0.conditioning !== 'unconditioned') {
        if (z0.unconditioned_kind != null) at(['unconditioned_kind'], 'only an unconditioned zone has an unconditioned_kind')
        return
      }
      if (z0.unconditioned_kind == null) at(['unconditioned_kind'], "required for an unconditioned zone ('ventilated_loft')")
      const sp = z0.setpoints
      for (const k of ['heat_c', 'cool_c', 'setback_c', 'hours_ref', 'heat_ref', 'cool_ref', 'control_strategy'] as const) if (sp[k] != null) at(['setpoints', k], 'an unconditioned zone has no setpoints: nothing heats or cools it')
      if (z0.emitters.length) at(['emitters'], 'an unconditioned zone has no emitters')
      if (z0.ventilation.length) at(['ventilation'], 'an unconditioned zone has no ventilation entries: its air is its infiltration_ach')
      const pr = z0.profile_refs
      if (pr.occupancy != null || pr.lighting.length || pr.equipment.length || pr.auxiliary.length) at(['profile_refs'], 'an unconditioned zone has no people, lighting or equipment')
      if (z0.infiltration_q50 != null) at(['infiltration_q50'], 'an unconditioned zone states its air as infiltration_ach')
      if (z0.infiltration_ach == null) at(['infiltration_ach'], 'required: the unconditioned space\'s air changes an hour')
    })
    doc.system_groups.forEach((g, i) => {
      g.zones.forEach((zid, j) => {
        if (uncond.has(zid)) ctx.addIssue({ code: 'custom', path: ['system_groups', i, 'zones', j], message: `zone "${zid}" is unconditioned: no system serves it` })
        if (!zoneIds.has(zid)) ctx.addIssue({ code: 'custom', path: ['system_groups', i, 'zones', j], message: `system group "${g.id}" serves zone "${zid}", which does not exist` })
      })
    })
    // Brief 108: emitter ids are unique; a wet emitter's system is a heating group that serves its zone; a
    // fixed-output unit names no system.
    const emitterIds = new Set<string>()
    doc.zones.forEach((z0, i) => {
      z0.emitters.forEach((e, j) => {
        const p = ['zones', i, 'emitters', j]
        if (emitterIds.has(e.id)) ctx.addIssue({ code: 'custom', path: [...p, 'id'], message: `emitter id "${e.id}" is used twice` })
        emitterIds.add(e.id)
        // Brief 119: only the cooling kinds cool, and a unit that does not heat must cool.
        if (!COOLING_KINDS.includes(e.kind)) {
          if (e.cooling_output_w != null) ctx.addIssue({ code: 'custom', path: [...p, 'cooling_output_w'], message: `a ${e.kind} does not cool; leave empty` })
          if (!e.heats) ctx.addIssue({ code: 'custom', path: [...p, 'heats'], message: `a ${e.kind} heats` })
        }
        if (!e.heats) {
          if (e.system_group_id != null) ctx.addIssue({ code: 'custom', path: [...p, 'system_group_id'], message: 'a unit that does not heat names no heating system' })
          return
        }
        if (FIXED_OUTPUT_KINDS.includes(e.kind)) {
          if (e.system_group_id != null) ctx.addIssue({ code: 'custom', path: [...p, 'system_group_id'], message: `a ${e.kind} unit has a fixed output and names no system` })
          return
        }
        if (e.system_group_id == null) return  // missing: the engine names it
        const g = doc.system_groups.find((x) => x.id === e.system_group_id)
        if (!g) ctx.addIssue({ code: 'custom', path: [...p, 'system_group_id'], message: `emitter "${e.id}" names system "${e.system_group_id}", which does not exist` })
        else if (g.service !== 'heating') ctx.addIssue({ code: 'custom', path: [...p, 'system_group_id'], message: `emitter "${e.id}" names "${g.id}", a ${g.service} system, not heating` })
        else if (!g.zones.includes(z0.id)) ctx.addIssue({ code: 'custom', path: [...p, 'system_group_id'], message: `emitter "${e.id}" is in zone "${z0.id}", which its system "${g.id}" does not serve` })
      })
    })
    // Brief 112: efficacy is a lighting system's; a lighting profile states lux or a W/m², not both.
    doc.system_groups.forEach((g, i) => {
      // Brief 120: hot water with priority is on a heating system with a capacity, and names a hot water system.
      if (g.dhw_priority_group_id != null) {
        const at = ['system_groups', i, 'dhw_priority_group_id']
        const d = doc.system_groups.find((x) => x.id === g.dhw_priority_group_id)
        if (g.service !== 'heating') ctx.addIssue({ code: 'custom', path: at, message: `a ${g.service} system heats no hot water first; leave empty` })
        else if (!d) ctx.addIssue({ code: 'custom', path: at, message: `"${g.id}" heats hot water system "${g.dhw_priority_group_id}" first, which does not exist` })
        else if (d.service !== 'dhw') ctx.addIssue({ code: 'custom', path: at, message: `"${d.id}" is a ${d.service} system, not hot water` })
        else if (g.capacity_kw == null && !(g.performance?.kind === 'heat_pump' && g.performance.points)) ctx.addIssue({ code: 'custom', path: ['system_groups', i, 'capacity_kw'], message: `"${g.id}" heats hot water first, so it needs its capacity (kW)` })
      }
      // Brief 120: a water heater's store is a hot water system's, and needs the heater's output to refill it.
      if (g.storage_litres != null) {
        const at = ['system_groups', i, 'storage_litres']
        const by = doc.system_groups.find((x) => x.dhw_priority_group_id === g.id)
        if (g.service !== 'dhw') ctx.addIssue({ code: 'custom', path: at, message: `a ${g.service} system stores no hot water; leave empty` })
        else if (by) ctx.addIssue({ code: 'custom', path: at, message: `"${g.id}" is heated first by "${by.id}": a store on a boiler's priority circuit is not modelled yet (its hot water is taken from the boiler hour by hour); leave empty` })
        else if (g.capacity_kw == null) ctx.addIssue({ code: 'custom', path: ['system_groups', i, 'capacity_kw'], message: `"${g.id}" stores ${g.storage_litres} litres, so it needs its water heater's output (kW) to refill it` })
      }
      if (g.service === 'dhw' && g.capacity_kw != null) {
        const by = doc.system_groups.find((x) => x.dhw_priority_group_id === g.id)
        if (by) ctx.addIssue({ code: 'custom', path: ['system_groups', i, 'capacity_kw'], message: `"${g.id}" is heated first by "${by.id}", whose capacity is its limit; leave this empty, or give it its own water heater` })
      }
      if (g.service !== 'lighting' && (g.daylight_control != null || g.occupancy_factor_fo != null)) ctx.addIssue({ code: 'custom', path: ['system_groups', i, g.daylight_control != null ? 'daylight_control' : 'occupancy_factor_fo'], message: `a ${g.service} system has no lighting controls; leave empty` })
      if (g.service !== 'lighting' && g.efficacy_w_m2_per_100lux != null) ctx.addIssue({ code: 'custom', path: ['system_groups', i, 'efficacy_w_m2_per_100lux'], message: `a ${g.service} system has no luminaire efficacy; leave empty` })
    })
    // Brief 114: pumps on heating, cooling and hot water systems; a schedule only when they run to one.
    const schedIds = new Set(doc.profiles.filter((p) => p.kind === 'schedule').map((p) => p.id))
    const scheduleRef = (runs: string, ref: string | null, at: (string | number)[], what: string) => {
      if (runs === 'schedule' && ref == null) ctx.addIssue({ code: 'custom', path: [...at, 'schedule_ref'], message: `${what} runs to a schedule: name it` })
      if (ref != null && !schedIds.has(ref)) ctx.addIssue({ code: 'custom', path: [...at, 'schedule_ref'], message: `schedule "${ref}" does not exist` })
      if (runs === 'continuous' && ref != null) ctx.addIssue({ code: 'custom', path: [...at, 'schedule_ref'], message: `${what} runs continuously, so it has no schedule; leave empty` })
    }
    doc.system_groups.forEach((g, i) => {
      if (g.pumps == null) return
      const at = ['system_groups', i, 'pumps']
      if (!PUMP_SERVICES.includes(g.service)) ctx.addIssue({ code: 'custom', path: at, message: `a ${g.service} system has no pumps; leave empty` })
      if (g.pumps.runs === 'with_demand' && g.pumps.schedule_ref != null) ctx.addIssue({ code: 'custom', path: [...at, 'schedule_ref'], message: 'pumps that run with demand have no schedule; leave empty' })
      scheduleRef(g.pumps.runs, g.pumps.schedule_ref, at, `the pumps of "${g.id}"`)
      const sm = g.pumps.season_months
      if (sm != null && g.pumps.runs !== 'continuous') ctx.addIssue({ code: 'custom', path: [...at, 'season_months'], message: 'only pumps that run continuously have a season; leave empty' })
      if (sm != null && new Set(sm).size !== sm.length) ctx.addIssue({ code: 'custom', path: [...at, 'season_months'], message: 'a month is given twice' })
    })
    // Brief 132: a store's loss on a hot water system; pipework on heating or hot water; each place exists.
    const lossZones = new Set(doc.zones.map((z0) => z0.id))
    const lossAt = (loc: { kind: string; zone_id?: string }, at: (string | number)[]) => {
      if (loc.kind === 'zone' && !lossZones.has(loc.zone_id!)) ctx.addIssue({ code: 'custom', path: [...at, 'location', 'zone_id'], message: `zone "${loc.zone_id}" does not exist` })
    }
    doc.system_groups.forEach((g, i) => {
      if (g.store_loss != null) {
        const at = ['system_groups', i, 'store_loss']
        if (g.service !== 'dhw') ctx.addIssue({ code: 'custom', path: at, message: `a ${g.service} system has no hot water store; leave empty` })
        lossAt(g.store_loss.location, at)
      }
      const pipeIds = new Set<string>()
      ;(g.pipework ?? []).forEach((r, j) => {
        const at = ['system_groups', i, 'pipework', j]
        if (g.service !== 'heating' && g.service !== 'dhw') ctx.addIssue({ code: 'custom', path: at, message: `a ${g.service} system has no water pipework; leave empty` })
        if (pipeIds.has(r.id)) ctx.addIssue({ code: 'custom', path: [...at, 'id'], message: `pipework id "${r.id}" is used twice` })
        pipeIds.add(r.id)
        lossAt(r.location, at)
        if ('m_per_m2' in r.length && r.location.kind !== 'zone') ctx.addIssue({ code: 'custom', path: [...at, 'length'], message: 'a length per m² of floor needs the run to be in a zone' })
        scheduleRef(r.runs, r.schedule_ref, at, `pipework "${r.id}"`)
        if (r.season_months != null && new Set(r.season_months).size !== r.season_months.length) ctx.addIssue({ code: 'custom', path: [...at, 'season_months'], message: 'a month is given twice' })
      })
    })
    const otherIds = new Set<string>()
    doc.other_loads.forEach((o, i) => {
      const at = ['other_loads', i]
      if (otherIds.has(o.id)) ctx.addIssue({ code: 'custom', path: [...at, 'id'], message: `other load id "${o.id}" is used twice` })
      otherIds.add(o.id)
      scheduleRef(o.runs, o.schedule_ref, at, `"${o.id}"`)
    })
    doc.zones.forEach((z0, i) => z0.ventilation.forEach((v, j) => {
      const at = ['zones', i, 'ventilation', j]
      if (v.runs === 'demand' && v.demand_min_fraction == null) ctx.addIssue({ code: 'custom', path: [...at, 'demand_min_fraction'], message: 'fans on demand need their least share of the flow (0 to 1)' })
      if (v.runs !== 'demand' && v.demand_min_fraction != null) ctx.addIssue({ code: 'custom', path: [...at, 'demand_min_fraction'], message: 'only for fans on demand; leave empty' })
      if (v.runs === 'continuous' && v.control_schedule_ref != null && v.control_schedule_ref !== 'always_on') ctx.addIssue({ code: 'custom', path: [...at, 'control_schedule_ref'], message: 'fans that run continuously have no schedule; leave empty' })
      if (v.runs === 'schedule' && (v.control_schedule_ref == null || !schedIds.has(v.control_schedule_ref))) ctx.addIssue({ code: 'custom', path: [...at, 'control_schedule_ref'], message: 'fans that run to a schedule need a schedule profile' })
      if (v.runs === 'demand' && (v.control_schedule_ref == null || (v.control_schedule_ref !== 'always_on' && !schedIds.has(v.control_schedule_ref)))) ctx.addIssue({ code: 'custom', path: [...at, 'control_schedule_ref'], message: 'fans on demand need the hours they may run: always_on or a schedule profile' })
    }))
    // Brief 115: weather-driven air states its terrain, crack exponent and the single-sided choice; 'today' none of them.
    {
      const air = doc.building.air, at = ['building', 'air']
      if (air.method === 'weather_driven') {
        if (doc.building.site.terrain == null) ctx.addIssue({ code: 'custom', path: ['building', 'site', 'terrain'], message: 'weather-driven air needs the terrain (open, suburban, urban or city)' })
        if (air.exponent == null) ctx.addIssue({ code: 'custom', path: [...at, 'exponent'], message: 'weather-driven air needs the cracks\' flow exponent (0.67 is usual)' })
        if (air.single_sided_turbulence == null) ctx.addIssue({ code: 'custom', path: [...at, 'single_sided_turbulence'], message: 'say whether single-sided rooms take EN 16798-7\'s wind turbulence term' })
      } else {
        if (air.exponent != null) ctx.addIssue({ code: 'custom', path: [...at, 'exponent'], message: 'today\'s air method has no crack exponent; leave empty' })
        if (air.single_sided_turbulence != null) ctx.addIssue({ code: 'custom', path: [...at, 'single_sided_turbulence'], message: 'today\'s air method has no single-sided term; leave empty' })
      }
    }
    // Brief 114: the control map. One entry per target, which must exist; window fields only on a window entry.
    const ventIds = new Set(doc.zones.flatMap((z0) => z0.ventilation.map((v) => v.id)))
    const ctlIds = new Set<string>(), targets = new Set<string>()
    doc.controls.forEach((c, i) => {
      const at = ['controls', i]
      if (ctlIds.has(c.id)) ctx.addIssue({ code: 'custom', path: [...at, 'id'], message: `control id "${c.id}" is used twice` })
      ctlIds.add(c.id)
      const key = `${c.target.kind}|${c.target.ref}`
      if (c.target.kind === 'window' && uncond.has(c.target.ref)) ctx.addIssue({ code: 'custom', path: [...at, 'target', 'ref'], message: `zone "${c.target.ref}" is unconditioned: its windows have no rule` })
      if (targets.has(key)) ctx.addIssue({ code: 'custom', path: [...at, 'target'], message: `${c.target.kind} "${c.target.ref}" has two control entries; keep one` })
      targets.add(key)
      const g = doc.system_groups.find((x) => x.id === c.target.ref)
      const ok = c.target.kind === 'system' ? g != null && g.service !== 'lighting'
        : c.target.kind === 'lighting' ? g?.service === 'lighting'
          : c.target.kind === 'ventilation' ? ventIds.has(c.target.ref)
            : zoneIds.has(c.target.ref)
      if (!ok) ctx.addIssue({ code: 'custom', path: [...at, 'target', 'ref'], message: `no ${c.target.kind === 'window' ? 'zone' : c.target.kind === 'system' ? 'heating, cooling, hot water or other system' : c.target.kind === 'lighting' ? 'lighting system' : 'ventilation entry'} "${c.target.ref}"` })
      if (c.target.kind !== 'window') {
        if (c.hours_ref != null) ctx.addIssue({ code: 'custom', path: [...at, 'hours_ref'], message: 'the hours of a system or fans are on the thing itself (its heating hours, pumps or fans); hours here are a window\'s allowed opening hours' })
        for (const f of WINDOW_FIELDS) if (c[f] != null) ctx.addIssue({ code: 'custom', path: [...at, f], message: 'a window rule field; only on a window entry' })
      } else {
        if (c.hours_ref != null && !schedIds.has(c.hours_ref)) ctx.addIssue({ code: 'custom', path: [...at, 'hours_ref'], message: `schedule "${c.hours_ref}" does not exist` })
        if (c.open_above_ref != null && !doc.profiles.some((p) => p.id === c.open_above_ref && p.kind === 'temperature')) ctx.addIssue({ code: 'custom', path: [...at, 'open_above_ref'], message: `temperature profile "${c.open_above_ref}" does not exist` })
        if (c.open_above_ref != null && c.open_above_c != null) ctx.addIssue({ code: 'custom', path: [...at, 'open_above_c'], message: 'the windows open above a temperature profile or one temperature: keep one' })
        if (c.rule === 'timetable' && (c.open_above_ref != null || c.open_above_c != null)) ctx.addIssue({ code: 'custom', path: [...at, c.open_above_ref != null ? 'open_above_ref' : 'open_above_c'], message: 'a window on a timetable opens by its hours, not by temperature; leave empty' })
        if (c.rule === 'adaptive' && c.adaptive_category == null) ctx.addIssue({ code: 'custom', path: [...at, 'adaptive_category'], message: 'an adaptive window rule needs its EN 16798-1 category (I, II or III)' })
      }
    })
    doc.profiles.forEach((p, i) => {
      if (p.kind === 'lighting' && p.lux != null && p.magnitude != null) ctx.addIssue({ code: 'custom', path: ['profiles', i], message: `lighting "${p.id}" states both lux and a W/m²: keep one` })
    })
    const profileIds = new Set(doc.profiles.map((p) => p.id))
    const tempIds = new Set(doc.profiles.filter((p) => p.kind === 'temperature').map((p) => p.id))
    doc.zones.forEach((z0, i) => {
      for (const k of ['heat_ref', 'cool_ref'] as const) {
        const r = z0.setpoints[k]
        if (r != null && !tempIds.has(r)) ctx.addIssue({ code: 'custom', path: ['zones', i, 'setpoints', k], message: `temperature profile "${r}" does not exist` })
      }
      const refs = [z0.profile_refs.occupancy, ...z0.profile_refs.lighting, ...z0.profile_refs.equipment, ...z0.profile_refs.auxiliary]
      refs.forEach((r) => {
        if (r != null && !profileIds.has(r)) ctx.addIssue({ code: 'custom', path: ['zones', i, 'profile_refs'], message: `zone "${z0.id}" refers to profile "${r}", which does not exist` })
      })
    })
  })
export type ModelDocument = z.infer<typeof ModelDocument>
