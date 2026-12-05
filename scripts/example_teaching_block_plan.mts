/**
 * Worked example 4 (3 Dec 2026, Linzie 22:15: "a naturally ventilated school … BB101 criteria for a classroom"): a new
 * three-storey secondary school teaching block, naturally ventilated, made with the editor's own functions as the
 * other examples are. Writes docs/examples/teaching_block.plan.json.
 *
 *   L-shaped, three storeys of 3.4 m. The main wing runs east–west (64 × 18 m): eight classrooms face south, five face
 *   north, either side of a 2 m corridor. The second wing runs north from the west end (18 × 40 m more): five
 *   classrooms face west and five face east. Stairs and WCs at the junction and the east end. 23 classrooms a floor,
 *   69 in all, so every orientation and floor can be compared.
 *   Classrooms 8 × 8 m (64 m², 218 m³), three windows 2.0 × 1.8 m (sill 0.9 m) on the outside wall, top-hung, half the
 *   glass opens to 30°, trickle vents. Single-sided ventilation (depth 8 m ≤ 2.5 × the 3.4 m height).
 *   Fabric: the library's Standard new build, hard floors (insulated cavity U 0.28, double low-e U 1.4 g 0.42, flat roof U 0.18,
 *   slab U 0.22), concrete floors between storeys, q50 5, ISO 14683 bridging ×1.
 *   Use: BB101 (2018)'s classroom for overheating: 32 pupils (70 W sensible each), lighting 7.2 W/m², equipment
 *   10 W/m², 09:00–16:00 Monday to Friday with a lunch hour at noon, every week of the year (no holidays). Windows open
 *   by hand when the room is above 22 °C and warmer than outside, in teaching hours (08:00–17:00 weekdays).
 *   Heating: gas boiler on radiators, 20 °C 06:00–16:00, 12 °C otherwise (the library's school heating profile).
 *
 * Every typed value is an example input chosen for the demonstration, not a real building.
 * Run from frontend/:  npx vite-node ../scripts/example_teaching_block_plan.mts
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { applySet, setById } from '../frontend/src/sim2/geometry/applySet'
import { applyUse, useById } from '../frontend/src/sim2/geometry/applyUse'
import { type FabricType, type OwnProfile, type Plan, type PlanRoom, type PlanSystem, type SpaceType, type Win, FLOOR_NAMES, floorsOf, newPlan, onFloor, upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { TODAY } from '../frontend/src/thermal/schema/upgrade'

const root = path.resolve(__dirname, '..')
type XY = [number, number]
const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
const H = 3.4
const FLOORS = 3

// ─── Outline (x east, y north), anticlockwise. Wall runs: 0 south (t = x), 1 east of the main wing (t = y), 2 north of
// the main wing (t = 64 − x), 3 east of the north wing (t = y − 18), 4 north end of the north wing (t = 18 − x), 5 west
// (t = 58 − y).
const outline: XY[] = [[0, 0], [64, 0], [64, 18], [18, 18], [18, 58], [0, 58]]

/** One floor's rooms, with their kind and the windows on their outside walls. */
type R = { name: string; ring: XY[]; kind: 'classroom' | 'corridor' | 'wc' | 'stair'; facing?: 'S' | 'N' | 'E' | 'W' }
const floorRooms = (p: string): R[] => {
  const rs: R[] = []
  for (let k = 0; k < 8; k++) rs.push({ name: `${p} classroom S${k + 1}`, ring: rect(8 * k, 0, 8 * k + 8, 8), kind: 'classroom', facing: 'S' })
  rs.push({ name: `${p} corridor (main wing)`, ring: rect(0, 8, 64, 10), kind: 'corridor' })
  rs.push({ name: `${p} WCs (west)`, ring: rect(0, 10, 8, 18), kind: 'wc' })
  rs.push({ name: `${p} stair (west)`, ring: rect(10, 10, 18, 18), kind: 'stair' })
  for (let k = 0; k < 5; k++) rs.push({ name: `${p} classroom N${k + 1}`, ring: rect(18 + 8 * k, 10, 26 + 8 * k, 18), kind: 'classroom', facing: 'N' })
  rs.push({ name: `${p} stair and WCs (east)`, ring: rect(58, 10, 64, 18), kind: 'stair' })
  rs.push({ name: `${p} corridor (north wing)`, ring: rect(8, 10, 10, 58), kind: 'corridor' })
  for (let k = 0; k < 5; k++) rs.push({ name: `${p} classroom W${k + 1}`, ring: rect(0, 18 + 8 * k, 8, 26 + 8 * k), kind: 'classroom', facing: 'W' })
  for (let k = 0; k < 5; k++) rs.push({ name: `${p} classroom E${k + 1}`, ring: rect(10, 18 + 8 * k, 18, 26 + 8 * k), kind: 'classroom', facing: 'E' })
  return rs
}

/** One floor's openings. Three windows on each classroom's main wall; corner rooms one more on the side wall. */
const floorWindows = (next: () => string, ground: boolean): Win[] => {
  const ws: Win[] = []
  const W = (wall: number, t: number, w = 2.0, h = 1.8, sill = 0.9, door = false) => ws.push({ id: next(), wall, t_m: t, width_m: w, height_m: h, sill_m: sill, shading_m: 0, ...(door ? { door: true } : {}) })
  const three = (wall: number, t0: number) => { for (const dx of [0.5, 3.0, 5.5]) W(wall, t0 + dx) }
  for (let k = 0; k < 8; k++) three(0, 8 * k) // south
  for (let k = 0; k < 5; k++) three(2, 6 + 8 * k) // north of the main wing: classroom N(5−k) at t = 64 − x
  for (let k = 0; k < 5; k++) three(3, 8 * k) // east of the north wing
  for (let k = 0; k < 5; k++) three(5, 8 * k) // west, from the north end: W5 first (t = 58 − y)
  W(1, 3.0) // S8's east wall
  W(5, 53.0) // S1's west wall
  W(4, 13.0); W(4, 3.0) // W5 and E5's north walls (t = 18 − x)
  W(1, 8.4, 1.2, 1.8, 0.9) // the main corridor's east end
  W(4, 8.4, 1.2, 1.8, 0.9) // the north wing corridor's north end
  W(5, 43.0, 1.0, 0.8, 1.9) // west WCs, high
  W(1, 13.0, 1.2, 1.8, 0.9) // east stair
  return ws
}

let plan: Plan = { ...newPlan(), storey_height_m: H }
const zones: Plan['zones'] = []
let nRoom = 0, nWin = 0
const kindOf = new Map<string, R>()
for (let f = 0; f < FLOORS; f++) {
  plan = onFloor(plan, f)
  const p = ['G', '1', '2'][f]!
  const rooms: PlanRoom[] = floorRooms(p).map((r) => {
    const id = `r${++nRoom}`
    zones.push({ id: `z${nRoom}`, name: r.name, use: null, heating: null, cooling: null } as Plan['zones'][number])
    kindOf.set(id, r)
    return { id, name: r.name, ring: r.ring, zone: `z${nRoom}` }
  })
  // Ground floor: the doors are drawn instead of the corridor-end windows they share a wall with.
  let windows = floorWindows(() => `w${++nWin}`, false)
  if (f === 0) {
    windows = windows.filter((w) => !((w.wall === 1 && w.t_m === 8.4) || (w.wall === 4 && w.t_m === 8.4)))
    windows.push({ id: `w${++nWin}`, wall: 1, t_m: 8.5, width_m: 1.0, height_m: 2.1, sill_m: 0, shading_m: 0, door: true })
    windows.push({ id: `w${++nWin}`, wall: 4, t_m: 8.5, width_m: 1.0, height_m: 2.1, sill_m: 0, shading_m: 0, door: true })
  }
  plan = { ...plan, blocks: [outline], rooms, windows, wall_spans: [], roof: { style: 'flat' } }
  plan = { ...plan, floors: plan.floors!.map((x, i) => (i === f ? { ...x, name: FLOOR_NAMES[f]! } : x)) }
}
plan = { ...plan, zones, next: { room: nRoom + 1, zone: nRoom + 1, system: 1 } }
const ALL = () => floorsOf(plan).flatMap((f) => f.rooms.map((r) => r.id))

// ─── Fabric: Standard new build on every room (Fabric's Apply), floor by floor ─────────────────────────────────────
for (let f = 0; f < FLOORS; f++) { plan = onFloor(plan, f); plan = applySet(plan, setById('set_standard_hard')!, plan.rooms.map((r) => r.id)) }
plan = onFloor(plan, 0)
const editType = (q: (t: FabricType) => boolean, v: Partial<FabricType>) => { plan = { ...plan, fabric_types: plan.fabric_types.map((t) => (q(t) ? { ...t, ...v } : t)) } }
editType((t) => t.element === 'glazing', { name: 'Double low-e, top-hung, half opens to 30°, trickle vents', opening: { style: 'top_hung', openable_fraction: 0.5, opening_angle_deg: 30, cd: 0.6 }, trickle: { area_mm2: 8000, cd: 0.6, flow_mode: 'single_sided' } })
editType((t) => t.element === 'partition', { name: 'Block partition', construction: 'interior_wall_block_plastered' })
if (!plan.fabric_types.some((t) => t.element === 'intermediate')) plan = { ...plan, fabric_types: [...plan.fabric_types, { id: 'f_intermediate', element: 'intermediate', name: 'Concrete floors between storeys', construction: 'interior_floor_ceiling', u: null }] }

plan = {
  ...plan,
  building: { ...plan.building!, q50: 5, tb_multiplier: 1, exposure: 'normal', terrain: 'suburban', air_method: 'weather_driven', single_sided_turbulence: true, design_outdoor: 'heating_99_6', warm_up_w_per_m2: null },
}

// ─── Profiles (the project's own): BB101's classroom day, lighting with it, the window hours ────────────────────────
const day = (xs: Array<[number, number, number]>) => { const d = Array(24).fill(0); for (const [a, b, v] of xs) for (let h = a; h < b; h++) d[h] = v; return d }
const zero = Array(24).fill(0)
const own = (key: string, name: string, t: OwnProfile['schedule_type'], weekday: number[], weekend = zero): OwnProfile => ({ key, name, schedule_type: t, from: null, day_types: { weekday, saturday: weekend, sunday: weekend }, monthly_multipliers: null })
const BB101_DAY = day([[9, 12, 1], [13, 16, 1]])
plan = {
  ...plan,
  own_profiles: [
    own('bb101_classroom', 'BB101 classroom: 09:00–16:00 weekdays, lunch 12–13, no holidays', 'occupancy', BB101_DAY),
    own('bb101_lighting', 'BB101 classroom lighting: 09:00–16:00 weekdays', 'lighting', day([[9, 16, 1]])),
    own('bb101_equipment', 'BB101 classroom equipment: as the pupils', 'equipment', BB101_DAY),
    own('teaching_windows', 'Windows may open: 08:00–17:00 weekdays', 'window_opening', day([[8, 17, 1]])),
  ],
  profiles: ['school_corridor_occupancy', 'school_lighting', 'school_heating_setpoint', 'school_ventilation_day'],
}

// ─── Spaces: the School use on every room, then classrooms as BB101 has them ───────────────────────────────────────
const todaysGains = (): Partial<SpaceType> => ({
  occupancy_rate: TODAY.occupancy_rate, sensible_w_per_person: TODAY.sensible_w_per_person, equipment_baseload_w_per_m2: 0,
  radiant_fraction: TODAY.gains_radiant_fraction, light_area_share: TODAY.area_share, light_gain_fraction: TODAY.gain_fraction,
  light_relationship: TODAY.lighting_relationship, daylight_factor: TODAY.daylight_factor, equip_area_share: TODAY.area_share,
  equip_gain_fraction: TODAY.gain_fraction, equip_relationship: TODAY.equipment_relationship, standby_factor: TODAY.standby_factor,
})
for (let f = 0; f < FLOORS; f++) { plan = onFloor(plan, f); plan = applyUse(plan, useById('use_school')!, plan.rooms.map((r) => r.id), todaysGains) }
plan = onFloor(plan, 0)
const sp = (borrowed: string) => plan.spaces.find((s) => s.borrowed === borrowed)!.id
const editSpace = (sid: string, q: Partial<SpaceType>) => { plan = { ...plan, spaces: plan.spaces.map((s) => (s.id === sid ? { ...s, ...q } : s)) } }
const copySpace = (from: string, nid: string, q: Partial<SpaceType>) => { plan = { ...plan, spaces: [...plan.spaces, { ...plan.spaces.find((s) => s.id === from)!, id: nid, ...q }] } }
const CL = sp('school_classroom'), COR = sp('school_corridor')
const WINDOWS = { rule: 'temperature' as const, open_above_c: 22, open_fraction: 1, hours: 'teaching_windows', controller: 'manual' as const }
editSpace(CL, {
  name: 'Classroom (BB101 2018)', occupancy: 'bb101_classroom', people_basis: 'per_room', people_per_room: 32, people_per_m2: null, sensible_w_per_person: 70, occupancy_rate: 1, light_relationship: 'independent', equip_relationship: 'independent',
  lighting: 'bb101_lighting', lighting_by: 'w_per_m2', lighting_w_per_m2: 7.2, lux: null, equipment: 'bb101_equipment', equipment_w_per_m2: 10, equipment_baseload_w_per_m2: 0,
  hot_water_basis: null, hot_water_litres: null, cool_c: null, cool_profile: null, heat_profile: 'school_heating_setpoint', windows: WINDOWS, ceiling: 'exposed', floor_finish: 'hard',
})
editSpace(COR, { windows: WINDOWS, equipment_w_per_m2: 0, equipment_baseload_w_per_m2: 0, people_per_m2: 0.1, lux: 100, hot_water_basis: null, hot_water_litres: null, cool_c: null, cool_profile: null, heat_profile: 'school_heating_setpoint', heat_c: null })
copySpace(COR, 's_wc', { name: 'WCs', lux: 200, people_per_m2: 0.05, hot_water_basis: 'per_m2', hot_water_litres: 4 })
copySpace(COR, 's_stair', { name: 'Stairs', lux: 100, people_per_m2: 0.05 })
const SPACE_OF = { classroom: CL, corridor: COR, wc: 's_wc', stair: 's_stair' } as const
for (let f = 0; f < FLOORS; f++) { plan = onFloor(plan, f); plan = { ...plan, rooms: plan.rooms.map((r) => ({ ...r, space: SPACE_OF[kindOf.get(r.id)!.kind] })) } }

// ─── Systems: a gas boiler on radiators, LED lighting, hot water from the boiler ───────────────────────────────────
const systems: PlanSystem[] = [
  { id: 'y1', service: 'heating', name: 'Gas boiler (radiators)', template: 'gas_boiler_heating', design_flow_c: 70, design_return_c: 50, capacity_kw: null, dhw_first: null },
  { id: 'y2', service: 'dhw', name: 'Hot water (boiler)', template: 'gas_boiler_dhw' },
  { id: 'y3', service: 'lighting', name: 'LED lighting', template: null, efficacy: 1.8 },
]
for (let f = 0; f < FLOORS; f++) {
  plan = onFloor(plan, f)
  plan = { ...plan, rooms: plan.rooms.map((r) => ({ ...r, systems: { heating: 'y1', lighting: 'y3', ...(kindOf.get(r.id)!.kind === 'wc' ? { dhw: 'y2' } : {}) } })) }
}
plan = onFloor(plan, 0)
plan = { ...plan, systems, dhw: { storage_c: 60, tap_c: 43, cold_c: 10, basis: null, litres: null, pump_w: 0, shape: 'follow_occupancy' }, next: { ...plan.next, system: systems.length + 1 } }
plan = upgradePlan(plan)

const built = buildDocument(plan)
if (!built.ok) throw new Error(JSON.stringify(built.issues, null, 1))
const note = 'Worked example 4 (3 Dec 2026): a new three-storey secondary school teaching block, naturally ventilated, L-shaped, 69 classrooms facing south, north, east and west on three floors, set up as BB101 (2018) has a classroom for its overheating assessment. Every typed value is an example input chosen for the demonstration, not a real building. Made by scripts/example_teaching_block_plan.mts.'
writeFileSync(path.join(root, 'docs/examples/teaching_block.plan.json'), JSON.stringify({ _note: note, plan }, null, 1) + '\n')
const fl = floorsOf(plan)
console.log('floors', fl.map((f) => `${f.name}: ${f.rooms.length} rooms, ${f.windows.length} openings`).join('; '), '| zones', (built.doc as any).zones.length, '| notes', (built as any).notes)
void ALL
