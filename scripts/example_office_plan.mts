/**
 * Worked example 4 (3 Dec 2026, Linzie's overnight stress test): a UK office extended over time, made with the editor's
 * own functions so every step is one the workspace offers. Writes docs/examples/extended_office.plan.json.
 *
 *   Core (1964), 42 × 14 m, four storeys: concrete frame, 9-inch solid brick (no solid wall in the library, so the
 *     closest wall with its U typed), 1980s aluminium double glazing in ribbon bays with top-hung vents, a flat asphalt
 *     roof with 25 mm of insulation (U typed), an uninsulated slab. Naturally ventilated; an old non-condensing gas
 *     boiler on steel radiators at 82/71 °C; a gas water heater; T8 lighting. Cellular offices to the south, open plan,
 *     meeting rooms, WCs, a stair core.
 *   Wing (1992), 30 × 16 m to the east, three storeys: insulated cavity (1990 Part L, U typed), 1990s double glazing in
 *     punched windows, a 25° gable over a cold loft. VRF heating and cooling (2015), extract to the WCs, a server room
 *     on the ground floor with its own DX cooling, point-of-use electric hot water.
 *   Extension (2021), 20 × 16 m to the north of the core's west end, two storeys: curtain wall (double low-e), an
 *     insulated flat roof and slab, an air source heat pump on fan coils, MVHR, LED lighting.
 *
 * Every typed value is an example input chosen for the stress test, not a real building.
 * Run from frontend/:  npx vite-node ../scripts/example_office_plan.mts [storey height m, default 3.3]
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { applyUse, useById } from '../frontend/src/sim2/geometry/applyUse'
import { setTypeOnRooms } from '../frontend/src/sim2/geometry/facade'
import { type EmitterType, type FabricType, type OwnProfile, type Plan, type PlanControl, type PlanRoom, type PlanSystem, type PlanZone, type SpaceType, type Win, FLOOR_NAMES, floorsOf, newPlan, onFloor, upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { defaultPumps } from '../frontend/src/thermal/catalogue/auxiliaryDefaults'
import { TODAY } from '../frontend/src/thermal/schema/upgrade'

const root = path.resolve(__dirname, '..')
type XY = [number, number]
const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
const H = Number(process.argv[2] ?? 3.3)
/** ROOM_H=1: each room at its wing's own floor-to-floor height (room.height_m, 3 Dec 2026). */
const ROOM_H = !!process.env.ROOM_H
/** Per-wing floor-to-floor heights the building really has (core 3.3, wing 3.6, extension 4.0). Written on the rooms
 * only when the plan can hold them (room.height_m); otherwise the one storey height above is used for all. */
const WING_H = { core: 3.3, wing: 3.6, ext: 4.0 } as const
type Wing = keyof typeof WING_H

// ─── Outlines (Shape). x east, y north, anticlockwise from the south-west corner. ────────────────────────────────────
const FULL: XY[] = [[0, 0], [72, 0], [72, 16], [42, 16], [42, 14], [20, 14], [20, 30], [0, 30]] // ground and first
const CORE_WING: XY[] = [[0, 0], [72, 0], [72, 16], [42, 16], [42, 14], [0, 14]] // second
const CORE: XY[] = [[0, 0], [42, 0], [42, 14], [0, 14]] // third

// ─── Rooms by floor ──────────────────────────────────────────────────────────────────────────────────────────────────
type R = [name: string, ring: XY[], wing: Wing, kind: string]
function coreRooms(k: number): R[] {
  const top = k === 3
  return [
    [k === 0 ? 'Reception' : 'Cellular office A', rect(0, 0, 8, 6), 'core', k === 0 ? 'reception' : 'cellular'],
    ['Cellular office B', rect(8, 0, 14, 6), 'core', 'cellular'],
    ['Cellular office C', rect(14, 0, 20, 6), 'core', 'cellular'],
    ['Cellular office D', rect(20, 0, 26, 6), 'core', 'cellular'],
    ['Open plan south', rect(26, 0, 42, 6), 'core', 'open'],
    ['Corridor', rect(0, 6, 42, 8), 'core', 'corridor'],
    ['Stair and lift', rect(0, 8, 5, 14), 'core', 'stair'],
    ['WCs', rect(5, 8, 10, 14), 'core', 'wc'],
    [top ? 'Board room' : 'Meeting room', rect(10, 8, 18, 14), 'core', 'meeting'],
    ['Open plan north', rect(18, 8, 42, 14), 'core', 'open'],
  ].map(([n, ring, w, kind]) => [`Core ${FLOOR_NAMES[k]!.toLowerCase()}: ${n}`, ring, w, kind] as R)
}
function wingRooms(k: number): R[] {
  return ([
    ['Open plan south', rect(42, 0, 64, 8), 'wing', 'open'],
    ['Meeting rooms', rect(64, 0, 72, 8), 'wing', 'meeting'],
    ['Stair and WCs', rect(42, 8, 50, 16), 'wing', 'wc'],
    k === 0 ? ['Server room', rect(50, 8, 55, 16), 'wing', 'server'] : ['Tea point', rect(50, 8, 55, 16), 'wing', 'tea'],
    ['Open plan north', rect(55, 8, 72, 16), 'wing', 'open'],
  ] as R[]).map(([n, ring, w, kind]) => [`Wing ${FLOOR_NAMES[k]!.toLowerCase()}: ${n}`, ring, w, kind] as R)
}
function extRooms(k: number): R[] {
  const rs: R[] = k === 0
    ? [['Café and breakout', rect(0, 14, 12, 30), 'ext', 'cafe'], ['Training room', rect(12, 14, 20, 22), 'ext', 'meeting'], ['Meeting room', rect(12, 22, 20, 30), 'ext', 'meeting']]
    : [['Open plan', rect(0, 14, 14, 30), 'ext', 'open'], ['Quiet rooms', rect(14, 14, 20, 30), 'ext', 'meeting']]
  return rs.map(([n, ring, w, kind]) => [`Extension ${FLOOR_NAMES[k]!.toLowerCase()}: ${n}`, ring, w, kind] as R)
}
const FLOORS: Array<{ outline: XY[]; rooms: R[] }> = [
  { outline: FULL, rooms: [...coreRooms(0), ...wingRooms(0), ...extRooms(0)] },
  { outline: FULL, rooms: [...coreRooms(1), ...wingRooms(1), ...extRooms(1)] },
  { outline: CORE_WING, rooms: [...coreRooms(2), ...wingRooms(2)] },
  { outline: CORE, rooms: coreRooms(3) },
]

// ─── Windows: wall runs counted anticlockwise from the south-west corner of each floor's outline ─────────────────────
// FULL: 0 S (t=x), 1 E wing (t=y), 2 N wing (t=72−x), 3 wing step (t=16−y), 4 N core (t=42−x), 5 E ext (t=y−14),
//       6 N ext (t=20−x), 7 W (t=30−y).   CORE_WING: 0 S, 1 E, 2 N wing, 3 step, 4 N core (t=42−x), 5 W (t=14−y).
//   CORE: 0 S (t=x), 1 E (t=y), 2 N (t=42−x), 3 W (t=14−y).
type Ws = Array<Omit<Win, 'id'>>
const bays = (wall: number, t0: number, t1: number, pitch: number, w: number, h: number, sill: number, shade = 0): Ws => {
  const out: Ws = []
  for (let t = t0; t + pitch <= t1 + 1e-9; t += pitch) out.push({ wall, t_m: +(t + (pitch - w) / 2).toFixed(3), width_m: w, height_m: h, sill_m: sill, shading_m: shade })
  return out
}
const door = (wall: number, t: number, w = 1.8): Ws => [{ wall, t_m: t, width_m: w, height_m: 2.1, sill_m: 0, shading_m: 0, door: true }]
// Core ribbon bays: 1.2 × 1.5 m at 1.5 m centres (about 36 % of the wall). Wing: 1.8 × 1.6 m at 3 m centres (about
// 29 %). Extension curtain wall: 1.45 × 2.6 m at 1.5 m centres, with 0.5 m fins (about 76 %; the curtain wall's
// spandrels and mullions are wall).
const COREB = (wall: number, t0: number, t1: number) => bays(wall, t0, t1, 1.5, 1.2, 1.5, 0.9)
const WINGB = (wall: number, t0: number, t1: number) => bays(wall, t0, t1, 3.0, 1.8, 1.6, 0.9)
const EXTB = (wall: number, t0: number, t1: number) => bays(wall, t0, t1, 1.5, 1.45, 2.6, 0.3, 0.5)
function windowsOf(k: number): Ws {
  if (k <= 1) {
    const ws: Ws = [
      // South: core (0..42; the reception's entrance on the ground floor), wing (42..72).
      ...(k === 0 ? [...door(0, 3.1), ...COREB(0, 6, 42)] : COREB(0, 0, 42)), ...WINGB(0, 42, 72),
      // East of the wing, north of the wing (a side door on the ground floor), the north of the core east of the extension.
      ...WINGB(1, 0, 15), ...WINGB(2, 0, 30).filter((w) => !(k === 0 && w.t_m > 21 && w.t_m < 24)), ...(k === 0 ? door(2, 21.6, 1.0) : []),
      ...COREB(4, 0, 22),
      // Extension: east, north and west curtain walls (the café's door to the west on the ground floor).
      ...EXTB(5, 0, 16), ...EXTB(6, 0, 20), ...(k === 0 ? [...EXTB(7, 0, 6), ...door(7, 6.6, 1.8), ...EXTB(7, 9, 16)] : EXTB(7, 0, 16)),
      // The core's west gable: the offices at the south end only (stair to the north).
      ...COREB(7, 24, 30),
    ]
    return ws
  }
  if (k === 2) return [...COREB(0, 0, 42), ...WINGB(0, 42, 72), ...WINGB(1, 0, 15), ...WINGB(2, 0, 30), ...COREB(4, 0, 42), ...COREB(5, 8, 14)]
  return [...COREB(0, 0, 42), ...COREB(1, 0, 6), ...COREB(2, 0, 42), ...COREB(3, 8, 14)]
}

// ─── Fabric types (Fabric). Where the library has no match, the closest construction with its U typed. ─────────────
const fabric: FabricType[] = [
  { id: 'f_wall_core', element: 'wall', name: '1964 core: 9-inch solid brick, plastered (U typed: no solid wall in the library)', construction: 'cavity_wall_unfilled_1960s', u: 1.7 },
  { id: 'f_glz_core', element: 'glazing', name: '1964 core: 1980s aluminium double glazing, top-hung vents', construction: 'glazing_double_1990s', u: null, opening: { style: 'top_hung', openable_fraction: 0.3, opening_angle_deg: 30, cd: 0.6 } },
  { id: 'f_roof_core', element: 'roof', name: '1964 core: asphalt on concrete, 25 mm cork (U typed)', construction: 'flat_roof_standard', u: 1.0 },
  { id: 'f_floor_core', element: 'floor', name: '1964 core: uninsulated slab (U typed, ISO 13370 for the whole footprint)', construction: 'ground_floor_uninsulated', u: 0.45 },
  { id: 'f_wall_wing', element: 'wall', name: '1992 wing: partial-fill cavity (U typed, 1990 Part L)', construction: 'cavity_wall_standard', u: 0.45 },
  { id: 'f_glz_wing', element: 'glazing', name: '1992 wing: double glazing, aluminium, thermally broken', construction: 'glazing_double_1990s', u: null, opening: { style: 'side_hung', openable_fraction: 0.15, opening_angle_deg: 30, cd: 0.6 } },
  { id: 'f_roof_wing', element: 'roof', name: '1992 wing: 100 mm on the loft ceiling', construction: 'loft_ceiling_100mm', u: null },
  { id: 'f_loft_wing', element: 'roof', name: '1992 wing: loft slopes, tiles and felt', construction: 'pitched_roof_uninsulated', u: null },
  { id: 'f_floor_wing', element: 'floor', name: '1992 wing: slab, 25 mm insulation (U typed, ISO 13370)', construction: 'ground_floor_slab', u: 0.4 },
  { id: 'f_wall_ext', element: 'wall', name: '2021 extension: spandrels and cladding, 150 mm PIR', construction: 'cavity_wall_enhanced', u: null },
  { id: 'f_glz_ext', element: 'glazing', name: '2021 extension: curtain wall, double low-e', construction: 'double_low_e', u: null, trickle: { area_mm2: 4000, cd: 0.6, flow_mode: 'single_sided' } },
  { id: 'f_roof_ext', element: 'roof', name: '2021 extension: 200 mm PIR flat roof', construction: 'flat_roof_enhanced', u: null },
  { id: 'f_floor_ext', element: 'floor', name: '2021 extension: 150 mm XPS slab', construction: 'ground_floor_enhanced', u: null },
  { id: 'f_door', element: 'door', name: 'Doors', construction: 'timber_door_solid', u: null },
  { id: 'f_partition', element: 'partition', name: 'Block partitions', construction: 'interior_wall_block_plastered', u: null },
  { id: 'f_intermediate', element: 'intermediate', name: 'Concrete floors between storeys', construction: 'interior_floor_ceiling', u: null },
]
const T: Record<Wing, Record<'wall' | 'glazing' | 'roof' | 'floor', string>> = {
  core: { wall: 'f_wall_core', glazing: 'f_glz_core', roof: 'f_roof_core', floor: 'f_floor_core' },
  wing: { wall: 'f_wall_wing', glazing: 'f_glz_wing', roof: 'f_roof_wing', floor: 'f_floor_wing' },
  ext: { wall: 'f_wall_ext', glazing: 'f_glz_ext', roof: 'f_roof_ext', floor: 'f_floor_ext' },
}

// ─── Build the floors ────────────────────────────────────────────────────────────────────────────────────────────────
const allR = FLOORS.flatMap((f, k) => f.rooms.map((r) => ({ r, k })))
const zones: PlanZone[] = allR.map(({ r }, i) => ({ id: `z${i + 1}`, name: r[0], use: null, heating: null, cooling: null }))
let plan: Plan = { ...newPlan(), storey_height_m: H, fabric_types: fabric, zones }
const wingOf = new Map<string, Wing>(), kindOf = new Map<string, string>()
let n = 0, nw = 0
FLOORS.forEach((f, k) => {
  plan = onFloor(plan, k)
  const rooms: PlanRoom[] = f.rooms.map((r) => {
    n++
    wingOf.set(`r${n}`, r[2]); kindOf.set(`r${n}`, r[3])
    return { id: `r${n}`, name: r[0], ring: r[1], zone: `z${n}`, ...(ROOM_H ? { height_m: WING_H[r[2]] } : {}) }
  })
  const windows: Win[] = windowsOf(k).map((w) => ({ id: `w${++nw}`, ...w }))
  // Roofs: the wing's 25° gable (cold loft) on its top floor, as a roof part; the core's and extension's top floors flat.
  const roof_parts = k === 2 ? [{ id: 'rp_wing', name: 'Wing', ring: rect(42, 0, 72, 16), recipe: { style: 'gable' as const, pitch_deg: 25, ridge_axis: 'longest' as const, insulation: 'ceiling' as const, loft_slope_type: 'f_loft_wing', loft_ach: null } }] : []
  plan = { ...plan, blocks: [f.outline], rooms, windows, wall_spans: [], roof: { style: 'flat' }, roof_parts }
  plan = { ...plan, floors: plan.floors!.map((x, i) => (i === k ? { ...x, name: FLOOR_NAMES[k]! } : x)) }
  for (const w of ['core', 'wing', 'ext'] as Wing[]) {
    const ids = rooms.filter((r) => wingOf.get(r.id) === w).map((r) => r.id)
    if (ids.length) for (const e of ['wall', 'glazing', 'roof', 'floor'] as const) plan = setTypeOnRooms(plan, ids, T[w][e])
  }
})

// ─── Building (Fabric, Air leakage; Site) ───────────────────────────────────────────────────────────────────────────
plan = {
  ...plan,
  building: {
    ...plan.building!,
    // One q50 for the whole building (the plan has no other): core about 15, wing 8, extension 3, area-weighted 10.
    q50: 10, tb_multiplier: 1.5, exposure: 'normal', terrain: 'urban', air_method: 'weather_driven',
    design_outdoor: 'heating_99_6', warm_up_w_per_m2: null,
  },
}

// ─── Profiles (Profiles): the library has office occupancy and lighting only; the rest are the project's own. ───────
const hrs = (a: number, b: number, on: number, off: number) => Array.from({ length: 24 }, (_, h) => (h >= a && h < b ? on : off))
const own = (key: string, name: string, t: OwnProfile['schedule_type'], wd: number[], sat: number[], sun: number[]): OwnProfile => ({ key, name, schedule_type: t, from: null, day_types: { weekday: wd, saturday: sat, sunday: sun }, monthly_multipliers: null })
const PROFILES: OwnProfile[] = [
  own('off_heat', 'Office heating: 21 °C 07:00–19:00 weekdays, 12 °C otherwise', 'heating_setpoint', hrs(7, 19, 21, 12), Array(24).fill(12), Array(24).fill(12)),
  own('off_cool', 'Office cooling: 24 °C 07:00–19:00 weekdays, off (35 °C) otherwise', 'cooling_setpoint', hrs(7, 19, 24, 35), Array(24).fill(35), Array(24).fill(35)),
  own('off_hours', 'Office hours: 07:00–19:00 weekdays', 'ventilation', hrs(7, 19, 1, 0), Array(24).fill(0), Array(24).fill(0)),
  own('off_equip', 'Office equipment: 07:00–19:00 weekdays, 20 % standby', 'equipment', [0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.4, 0.8, 1, 1, 1, 0.9, 1, 1, 1, 0.8, 0.5, 0.3, 0.2, 0.2, 0.2, 0.2, 0.2], Array(24).fill(0.2), Array(24).fill(0.2)),
  own('srv_cool', 'Server room: 24 °C all the time', 'cooling_setpoint', Array(24).fill(24), Array(24).fill(24), Array(24).fill(24)),
  own('srv_load', 'Server load: all the time', 'equipment', Array(24).fill(1), Array(24).fill(1), Array(24).fill(1)),
  own('cafe_occ', 'Café: busy at lunch', 'occupancy', [0, 0, 0, 0, 0, 0, 0, 0.1, 0.3, 0.3, 0.2, 0.5, 1, 0.8, 0.3, 0.3, 0.2, 0.1, 0, 0, 0, 0, 0, 0], Array(24).fill(0), Array(24).fill(0)),
  own('meet_occ', 'Meeting rooms: in use about half the day', 'occupancy', [0, 0, 0, 0, 0, 0, 0, 0, 0.3, 0.6, 0.7, 0.5, 0.2, 0.4, 0.7, 0.6, 0.4, 0.1, 0, 0, 0, 0, 0, 0], Array(24).fill(0), Array(24).fill(0)),
]
plan = { ...plan, own_profiles: PROFILES, profiles: ['office_occupancy', 'office_lighting'] }

// ─── Spaces: the Office use on every room (Spaces' Apply), then each kind of room its own space type ───────────────
const todaysGains = (): Partial<SpaceType> => ({
  occupancy_rate: TODAY.occupancy_rate, sensible_w_per_person: TODAY.sensible_w_per_person, equipment_baseload_w_per_m2: 0,
  radiant_fraction: TODAY.gains_radiant_fraction, light_area_share: TODAY.area_share, light_gain_fraction: TODAY.gain_fraction,
  light_relationship: TODAY.lighting_relationship, daylight_factor: TODAY.daylight_factor, equip_area_share: TODAY.area_share,
  equip_gain_fraction: TODAY.gain_fraction, equip_relationship: TODAY.equipment_relationship, standby_factor: TODAY.standby_factor,
})
let every: PlanRoom[] = floorsOf(plan).flatMap((f) => f.rooms)
for (let k = 0; k < FLOORS.length; k++) { plan = onFloor(plan, k); plan = applyUse(plan, useById('use_office')!, plan.rooms.map((r) => r.id), todaysGains) }
const OPEN = plan.spaces.find((s) => s.borrowed === 'office')!.id
const editSpace = (sid: string, q: Partial<SpaceType>) => { plan = { ...plan, spaces: plan.spaces.map((s) => (s.id === sid ? { ...s, ...q } : s)) } }
const copySpace = (nid: string, q: Partial<SpaceType>) => { plan = { ...plan, spaces: [...plan.spaces, { ...plan.spaces.find((s) => s.id === OPEN)!, id: nid, ...q }] } }
// Windows in the naturally ventilated core open above 23 °C in office hours (by hand), half way.
// The cooled wing's 1992 windows still open: people open them above 26 °C (mixed mode in practice).
const WIN26 = { rule: 'temperature' as const, open_above_c: 26, open_fraction: 0.25, hours: 'off_hours', controller: 'manual' as const }
const WIN23 = { rule: 'temperature' as const, open_above_c: 23, open_fraction: 0.5, hours: 'off_hours', controller: 'manual' as const }
// One office (open plan, the library's): 10 m² a person, 300 lux, 1 l a day hot water, the office heating profile.
editSpace(OPEN, { name: 'Office, open plan', people_per_m2: 0.1, lux: 300, equipment: 'off_equip', equipment_w_per_m2: 12, hot_water_basis: 'per_person', hot_water_litres: 1, heat_profile: 'off_heat', cool_profile: 'off_cool', windows: WIN26 })
copySpace('s_open_nv', { name: 'Office, open plan (naturally ventilated)', cool_profile: null, cool_c: null, windows: WIN23 })
copySpace('s_cell_nv', { name: 'Cellular office (naturally ventilated)', borrowed: 'office', people_per_m2: 0.08, cool_profile: null, cool_c: null, windows: WIN23 })
copySpace('s_meet', { name: 'Meeting room', occupancy: 'meet_occ', people_per_m2: 0.5, equipment_w_per_m2: 5, hot_water_basis: null, hot_water_litres: null })
copySpace('s_meet_nv', { name: 'Meeting room (naturally ventilated)', occupancy: 'meet_occ', people_per_m2: 0.5, equipment_w_per_m2: 5, hot_water_basis: null, hot_water_litres: null, cool_profile: null, cool_c: null, windows: WIN23 })
copySpace('s_recep', { name: 'Reception', people_per_m2: 0.05, lux: 200, equipment_w_per_m2: 3, cool_profile: null, cool_c: null, windows: WIN23 })
copySpace('s_corr', { name: 'Corridor and stair', use: 'public', people_per_m2: 0.02, lux: 100, equipment_w_per_m2: 0, hot_water_basis: null, hot_water_litres: null, cool_profile: null, cool_c: null, heat_profile: null, heat_c: 18, heat_hours: 'off_hours', setback_c: 12, floor_finish: 'hard', ceiling: 'exposed' })
copySpace('s_wc', { name: 'WCs', use: 'public', people_per_m2: 0.05, lux: 200, equipment_w_per_m2: 0, hot_water_basis: 'per_m2', hot_water_litres: 2, cool_profile: null, cool_c: null, heat_profile: null, heat_c: 19, heat_hours: 'off_hours', setback_c: 12, floor_finish: 'hard', ceiling: 'exposed' })
copySpace('s_tea', { name: 'Tea point', use: 'other', people_per_m2: 0.1, lux: 200, equipment_w_per_m2: 20, hot_water_basis: 'per_m2', hot_water_litres: 3, floor_finish: 'hard' })
copySpace('s_cafe', { name: 'Café and breakout', use: 'other', occupancy: 'cafe_occ', people_per_m2: 0.3, lux: 200, equipment_w_per_m2: 8, hot_water_basis: 'per_m2', hot_water_litres: 2, floor_finish: 'hard' })
copySpace('s_server', { name: 'Server room', use: 'other', borrowed: null, occupancy: null, people_per_m2: null, lux: 200, light_relationship: 'independent', equipment: 'srv_load', equipment_w_per_m2: 150, equipment_baseload_w_per_m2: 150, equip_relationship: 'independent', hot_water_basis: null, hot_water_litres: null, heat_c: null, heat_profile: null, cool_c: 24, cool_profile: 'srv_cool', windows: { ...WIN26, open_above_c: 30 }, floor_finish: 'hard', ceiling: 'exposed' })
const SPACE: Record<string, (w: Wing) => string> = {
  open: (w) => (w === 'core' ? 's_open_nv' : OPEN), cellular: () => 's_cell_nv', meeting: (w) => (w === 'core' ? 's_meet_nv' : 's_meet'), reception: () => 's_recep',
  corridor: () => 's_corr', stair: () => 's_corr', wc: () => 's_wc', tea: () => 's_tea', cafe: () => 's_cafe', server: () => 's_server',
}
const dress = (r: PlanRoom): PlanRoom => ({ ...r, space: SPACE[kindOf.get(r.id)!]!(wingOf.get(r.id)!) })
for (let k = 0; k < FLOORS.length; k++) { plan = onFloor(plan, k); plan = { ...plan, rooms: plan.rooms.map(dress) } }

// ─── Systems ────────────────────────────────────────────────────────────────────────────────────────────────────────
const systems: PlanSystem[] = [
  { id: 'y1', service: 'heating', name: 'Core: non-condensing gas boiler (1988), radiators 82/71 °C', template: 'gas_boiler_noncondensing_heating', design_flow_c: 82, design_return_c: 71, capacity_kw: 250 },
  { id: 'y2', service: 'heating', name: 'Wing: VRF heating (2015)', template: 'vrf_heating', capacity_kw: 90 },
  { id: 'y3', service: 'cooling', name: 'Wing: VRF cooling (2015)', template: 'vrf_cooling', capacity_kw: 90 },
  { id: 'y4', service: 'cooling', name: 'Server room: DX split, 24/7', template: 'split_system_cooling', capacity_kw: 8 },
  { id: 'y5', service: 'heating', name: 'Extension: air source heat pump, fan coils 45/40 °C', template: 'ashp_heating', design_flow_c: 45, design_return_c: 40, capacity_kw: 60 },
  // The library has no heat pump that cools; the extension's reversible heat pump is given the VRF cooling template's
  // SEER as the nearest (a gap recorded in the findings).
  { id: 'y6', service: 'cooling', name: 'Extension: reversible heat pump cooling (VRF template: no ASHP cooling in the library)', template: 'vrf_cooling', capacity_kw: 50 },
  { id: 'y7', service: 'ventilation', name: 'Extension: MVHR', template: 'mvhr_standard', flow: 1.2, schedule: 'off_hours', runs: 'schedule' },
  { id: 'y8', service: 'ventilation', name: 'WC extract', template: 'mev_standard', flow: 5, schedule: 'off_hours', runs: 'schedule' },
  { id: 'y9', service: 'dhw', name: 'Core: gas water heater', template: 'gas_water_heater_direct_dhw' },
  { id: 'y10', service: 'dhw', name: 'Wing and extension: point-of-use electric', template: 'electric_immersion' },
  { id: 'y11', service: 'lighting', name: 'Core: T8 fluorescent', template: null, efficacy: 3.5 },
  { id: 'y12', service: 'lighting', name: 'Wing: T5 fluorescent', template: null, efficacy: 2.5 },
  { id: 'y13', service: 'lighting', name: 'Extension: LED', template: null, efficacy: 1.5 },
]
const emitter_types: EmitterType[] = [
  { id: 'et_rad', name: 'Steel panel radiator K2 600×1600', kind: 'radiator', rated_output_w: 2700, radiant_fraction: 0.3, rated_flow_c: 75, rated_return_c: 65, rated_room_c: 20, exponent_n: 1.3 },
  { id: 'et_vrf', name: 'VRF ceiling cassette 7.1 kW', kind: 'vrf_indoor', rated_output_w: 8000, radiant_fraction: 0, rated_flow_c: null, rated_return_c: null, rated_room_c: null, exponent_n: null, heats: true, cooling_output_w: 5600 },
  { id: 'et_vrf_h', name: 'VRF wall unit 2.8 kW, heating only (WCs and stairs)', kind: 'vrf_indoor', rated_output_w: 3200, radiant_fraction: 0, rated_flow_c: null, rated_return_c: null, rated_room_c: null, exponent_n: null, heats: true, cooling_output_w: null },
  { id: 'et_fcu', name: 'Four-pipe fan coil 4 kW', kind: 'fan_coil', rated_output_w: 4500, radiant_fraction: 0, rated_flow_c: 45, rated_return_c: 40, rated_room_c: 20, exponent_n: 1.0, cooling_output_w: 3500 },
  { id: 'et_split', name: 'DX wall unit 3.5 kW (cooling only)', kind: 'other', rated_output_w: null, radiant_fraction: 0, rated_flow_c: null, rated_return_c: null, rated_room_c: null, exponent_n: null, heats: false, cooling_output_w: 3500 },
]
// Emitters sized at roughly 1.3 × each room's area-based design loss (W/m²: core 90, wing VRF and extension by cooling).
const area = (ring: XY[]) => Math.abs(ring.reduce((t, p, i) => { const q = ring[(i + 1) % ring.length]!; return t + p[0] * q[1] - q[0] * p[1] }, 0)) / 2
const roomSys = (r: PlanRoom): Pick<PlanRoom, 'systems' | 'emitters'> => {
  const w = wingOf.get(r.id)!, kind = kindOf.get(r.id)!, a = area(r.ring)
  if (kind === 'server') return { systems: { cooling: 'y4', lighting: 'y12' }, emitters: [{ type: 'et_split', count: 3 }] }
  if (w === 'core') return { systems: { heating: 'y1', dhw: 'y9', lighting: 'y11', ...(kind === 'wc' ? { ventilation: 'y8' } : {}) }, emitters: [{ type: 'et_rad', count: Math.max(1, Math.ceil((a * 90) / 2700)) }] }
  if (w === 'wing') return { systems: { heating: 'y2', ...(kind === 'wc' || kind === 'stair' ? {} : { cooling: 'y3' }), dhw: 'y10', lighting: 'y12', ...(kind === 'wc' ? { ventilation: 'y8' } : {}) }, emitters: [kind === 'wc' || kind === 'stair' ? { type: 'et_vrf_h', count: Math.max(1, Math.ceil((a * 70) / 3200)) } : { type: 'et_vrf', count: Math.max(1, Math.ceil((a * 70) / 5600)) }] }
  return { systems: { heating: 'y5', cooling: 'y6', ventilation: 'y7', dhw: 'y10', lighting: 'y13' }, emitters: [{ type: 'et_fcu', count: Math.max(1, Math.ceil((a * 60) / 3500)) }] }
}
plan = { ...plan, systems, emitter_types, dhw: { storage_c: 60, tap_c: 43, cold_c: 10, basis: null, litres: null, pump_w: 0, shape: 'follow_occupancy' }, other_loads: [{ id: 'ol1', kind: 'lift', name: 'Passenger lift (core)', power_w: 3000, runs: 'schedule', schedule: 'off_hours' } as never] }
for (let k = 0; k < FLOORS.length; k++) { plan = onFloor(plan, k); plan = { ...plan, rooms: plan.rooms.map((r) => ({ ...r, ...roomSys(r) })) } }
plan = onFloor(plan, 0)
const controls: PlanControl[] = [
  { kind: 'system', ref: 'y1', controller: 'time_clock', note: 'Seven-day time clock and a weather compensator, set by the facilities manager' },
  { kind: 'system', ref: 'y2', controller: 'local', note: 'VRF wall controllers' },
  { kind: 'system', ref: 'y3', controller: 'local', note: null },
  { kind: 'system', ref: 'y5', controller: 'central_bms', note: null },
  { kind: 'ventilation', ref: 'y7', controller: 'central_bms', note: null },
]
plan = { ...plan, controls, next: { room: n + 1, zone: n + 1, system: systems.length + 1 } }
plan = upgradePlan(plan)
const first = buildDocument(plan)
if (!first.ok) throw new Error(JSON.stringify(first.issues.slice(0, 20), null, 1))
for (const x of plan.systems.filter((s) => s.service === 'heating' || s.service === 'cooling')) {
  const d = defaultPumps(first.doc as Parameters<typeof defaultPumps>[0], `${x.service}_${x.id}`)
  if (!d) continue
  const [basis, value] = Object.entries(d.power)[0] as [NonNullable<PlanSystem['pumps']>['basis'], number]
  plan = { ...plan, systems: plan.systems.map((s) => (s.id === x.id ? { ...s, pumps: { basis, value, speed: d.speed, runs: d.runs, schedule: d.schedule_ref ?? null, default_from: d.default_from } } : s)) }
}
const built = buildDocument(plan)
if (!built.ok) throw new Error(JSON.stringify(built.issues.slice(0, 20), null, 1))
every = floorsOf(plan).flatMap((f) => f.rooms)
const note = `Worked example 4 (3 Dec 2026, overnight stress test): a UK office extended over time. 1964 core (4 storeys, naturally ventilated, gas boiler and radiators), 1992 wing (3 storeys, VRF, server room), 2021 extension (2 storeys, curtain wall, heat pump and MVHR). ${every.length} rooms in ${every.length} zones. ${ROOM_H ? 'Each wing at its own floor-to-floor height (core 3.3 m, wing 3.6 m, extension 4.0 m).' : `Storey height ${H} m for every floor.`} Every typed value is an example input chosen for the test, not a real building. Made by scripts/example_office_plan.mts.`
const out = process.env.OUT ?? path.join(root, 'docs/examples/extended_office.plan.json')
writeFileSync(out, JSON.stringify({ _note: note, plan }, null, 1) + '\n')
const d = built.doc as { zones: unknown[]; surfaces: Array<{ kind: string; area_m2: number }> }
console.log('rooms', every.length, 'zones', d.zones.length, 'surfaces', d.surfaces.length, 'floor m²', built.totals.floor_m2, 'glazing m²', built.totals.glazing_m2, 'wall net m²', built.totals.wall_net_m2)
console.log('notes:', built.notes)
