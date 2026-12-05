/**
 * Worked example 4 (3 Dec 2026, Linzie: "a student resi tower block ... different geometry, numbers of storeys, and
 * windows"): a made-up 14-storey UK student residential tower, built with the editor's own functions in the order the
 * workspace asks for them (Shape, Fabric, Spaces, Profiles, Systems, Controls). Every typed value is an example input
 * chosen for the stress test, not a real building.
 *
 *   "Calder Court": a 30 × 14 m slab, long faces south and north, 14 storeys of 3.0 m (42 m tall).
 *   Ground floor: entrance lobby, common room (big south glazing), gym, study room, laundry, bike store, plant room
 *   (the hot water cylinders), core (stair, two lifts, risers) and the corridor.
 *   Floors 1–13, all the same (drawn once, then "Copy floor up"): two clusters (A west, B east) of seven en-suite
 *   bedrooms and a dual-aspect kitchen/living room, either side of a 1.6 m corridor, with the core on the north side.
 *   South bedrooms have tall 1.8 × 2.4 m windows; north bedrooms 1.2 × 1.5 m. Windows restricted to 100 mm (side-hung,
 *   about 10 % of the glass), as student halls usually are.
 *   Fabric: 2024 new build (walls U 0.18, windows U 1.2 g 0.42, roof U 0.11, ground floor U 0.15), q50 4.
 *   Systems (as designed): electric panel heaters in bedrooms and kitchens, an air source heat pump on radiators for
 *   the ground floor's common rooms, MVHR to every cluster (8 l/s a bedroom, 13 l/s a kitchen, continuous),
 *   communal hot water from an ASHP (45 l a person a day), LED lighting, two lifts.
 *
 * Options let the scenario script change one thing at a time (stage, glazing, orientation, storeys, …).
 * Run from frontend/:  TOWER_WRITE=1 npx vite-node ../scripts/example_student_tower_plan.mts   (writes docs/examples/student_tower.plan.json)
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { applySet, setById } from '../frontend/src/sim2/geometry/applySet'
import { applyUse, useById } from '../frontend/src/sim2/geometry/applyUse'
import { setTypeOn, setTypeOnRooms } from '../frontend/src/sim2/geometry/facade'
import { type EmitterType, type FabricType, type OwnProfile, type Plan, type PlanControl, type PlanRoom, type PlanSystem, type SpaceType, type Win, allRooms, copyFloor, floorsOf, newPlan, onFloor, upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { defaultPumps } from '../frontend/src/thermal/catalogue/auxiliaryDefaults'
import { TODAY } from '../frontend/src/thermal/schema/upgrade'

type XY = [number, number]
const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

export type TowerOptions = {
  /** Upper floors above the ground floor (13 → 14 storeys). */
  upper?: number
  /** South bedroom window width × height (m); the kitchens' windows scale with the same factor. */
  southWin?: [number, number]
  /** Window opening: share of each window that opens (0.1 ≈ 100 mm restrictor), null: fixed. */
  openable?: number | null
  /** Windows open above this °C (Controls); null: no rule. */
  openAbove?: number | null
  /** Whole-building rotation, degrees (0: long faces south and north). Done by rotating the outline as drawn. */
  rotate?: number
  /** Fabric U overrides. */
  wallU?: number; winU?: number; winG?: number | null
  q50?: number
  tbMultiplier?: number
  /** MVHR on (as designed) or off (natural: trickle vents only). */
  mvhr?: boolean
  /** Corridor gains from the hot water pipework, W/m² of corridor (CIBSE CP1 losses), 0: none. */
  corridorPipeWm2?: number
  /** Bedroom heating setpoint, °C. */
  bedHeatC?: number
  /** Cluster rooms grouped into one zone per cluster per floor (fewer zones), not a zone per room. */
  coarseZones?: boolean
  /** Use the shaded south: overhang depth on the south windows, m. */
  southShade?: number
  /** Brief 128: the MVHR's summer bypass (default on: room above 23 °C, outside 12 °C or warmer); false: none. */
  bypass?: boolean
  bypassAboveC?: number
}

export function buildTower(o: TowerOptions = {}): Plan {
  const UPPER = o.upper ?? 13
  const [sw, sh] = o.southWin ?? [1.8, 2.4]
  const H = 3.0
  // ─── Shape: ground floor ────────────────────────────────────────────────────────────────────────────────────────
  // Plate 30 × 14 m, x east, y north. Runs anticlockwise: 0 south (t = x), 1 east (t = y), 2 north (t = 30 − x),
  // 3 west (t = 14 − y). Corridor y 6–7.6; core x 12–18 on the north side.
  const outline: XY[] = rect(0, 0, 30, 14)
  const GROUND: Array<[string, XY[]]> = [
    ['Entrance lobby and reception', rect(0, 0, 9, 6)],
    ['Common room', rect(9, 0, 24, 6)],
    ['Gym', rect(24, 0, 30, 6)],
    ['Ground corridor', rect(0, 6, 30, 7.6)],
    ['Study room', rect(0, 7.6, 6, 14)],
    ['Laundry', rect(6, 7.6, 12, 14)],
    ['Core (stair, lifts, risers)', rect(12, 7.6, 18, 14)],
    ['Bike store', rect(18, 7.6, 24, 14)],
    ['Plant room (hot water cylinders)', rect(24, 7.6, 30, 14)],
  ]
  const TYPICAL: Array<[string, XY[]]> = [
    ['Kitchen A', rect(0, 0, 6, 6)],
    ['Bedroom A1', rect(6, 0, 9, 6)], ['Bedroom A2', rect(9, 0, 12, 6)], ['Bedroom A3', rect(12, 0, 15, 6)],
    ['Bedroom B1', rect(15, 0, 18, 6)], ['Bedroom B2', rect(18, 0, 21, 6)], ['Bedroom B3', rect(21, 0, 24, 6)],
    ['Kitchen B', rect(24, 0, 30, 6)],
    ['Corridor', rect(0, 6, 30, 7.6)],
    ['Bedroom A4', rect(0, 7.6, 3, 14)], ['Bedroom A5', rect(3, 7.6, 6, 14)], ['Bedroom A6', rect(6, 7.6, 9, 14)], ['Bedroom A7', rect(9, 7.6, 12, 14)],
    ['Core', rect(12, 7.6, 18, 14)],
    ['Bedroom B4', rect(18, 7.6, 21, 14)], ['Bedroom B5', rect(21, 7.6, 24, 14)], ['Bedroom B6', rect(24, 7.6, 27, 14)], ['Bedroom B7', rect(27, 7.6, 30, 14)],
  ]
  // Rotation: the outline and rooms turned about the plate's centre (the user would draw it turned).
  const th = ((o.rotate ?? 0) * Math.PI) / 180
  const rot = (p: XY): XY => {
    if (!th) return p
    const [x, y] = [p[0] - 15, p[1] - 7]
    return [Math.round((15 + x * Math.cos(th) - y * Math.sin(th)) * 1e6) / 1e6, Math.round((7 + x * Math.sin(th) + y * Math.cos(th)) * 1e6) / 1e6]
  }
  const R = (ring: XY[]) => ring.map(rot)

  let n = 0, zn = 0
  const zoneIds = new Map<string, string>()
  const roomsOf = (list: Array<[string, XY[]]>, zoneOf: (name: string) => string): PlanRoom[] =>
    list.map(([name, ring]) => ({ id: `r${++n}`, name, ring: R(ring), zone: zoneOf(name) }))
  const zones: Plan['zones'] = []
  const zoneFor = (name: string) => {
    if (!zoneIds.has(name)) { const id = `z${++zn}`; zoneIds.set(name, id); zones.push({ id, name, use: null, heating: null, cooling: null }) }
    return zoneIds.get(name)!
  }
  // Coarse zoning (option): each cluster's bedrooms on one side in one zone.
  const typicalZone = (name: string) => {
    if (!o.coarseZones) return zoneFor(name)
    const m = /^Bedroom ([AB])(\d)$/.exec(name)
    if (!m) return zoneFor(name)
    return zoneFor(`Bedrooms ${m[1]} ${Number(m[2]) <= 3 ? 'south' : 'north'}`)
  }

  const wins: Win[] = []
  const W = (wall: number, t: number, w: number, h: number, sill: number, x: { door?: boolean; shade?: number } = {}) =>
    wins.push({ id: `w${wins.length + 1}`, wall, t_m: t, width_m: w, height_m: h, sill_m: sill, shading_m: x.shade ?? 0, ...(x.door ? { door: true } : {}) })

  let plan: Plan = { ...newPlan(), blocks: [R(outline)], storey_height_m: H, rooms: roomsOf(GROUND, zoneFor), zones, next: { room: 1, zone: 1, system: 1 } }
  // Ground floor openings. South: the lobby's glazed screen and entrance doors, the common room's five tall lights,
  // the gym's two. East: the gym. North: study, laundry, the bike store's doors, the plant room's door. West: lobby.
  W(0, 0.8, 2.4, 2.6, 0.2); W(0, 3.6, 1.8, 2.4, 0, { door: true }); W(0, 6.2, 2.4, 2.6, 0.2)
  for (const t of [9.6, 12.4, 15.2, 18.0, 20.8]) W(0, t, 2.4, 2.6, 0.2)
  W(0, 24.8, 2.0, 2.0, 0.6); W(0, 27.4, 2.0, 2.0, 0.6)
  W(1, 1.0, 2.0, 2.0, 0.6); W(1, 3.6, 2.0, 2.0, 0.6); W(1, 6.3, 1.0, 2.1, 0, { door: true })
  W(2, 0.8, 1.0, 2.1, 0, { door: true }); W(2, 2.4, 2.0, 1.5, 0.9) // plant room door, louvre-ish window
  W(2, 7.0, 1.8, 2.1, 0, { door: true }); W(2, 9.6, 1.8, 2.1, 0, { door: true }) // bike store
  W(2, 19.0, 1.5, 1.2, 1.2); W(2, 25.0, 2.0, 1.5, 0.9); W(2, 27.6, 1.6, 1.5, 0.9) // laundry, study
  W(3, 6.4, 1.0, 2.1, 0, { door: true }); W(3, 9.0, 2.0, 2.4, 0.3); W(3, 11.6, 2.0, 2.4, 0.3)
  plan = { ...plan, windows: wins.splice(0) }

  // ─── Shape: first floor, drawn once (the typical floor) ──────────────────────────────────────────────────────────
  plan = onFloor(plan, 1)
  const scale = (sw * sh) / (1.8 * 2.4)
  const kw = Math.min(2.6, 2.4 * Math.sqrt(scale)), kh = Math.min(2.6, 2.4 * Math.sqrt(scale))
  const shade = o.southShade ?? 0
  // South: Kitchen A's two, six bedrooms one each, Kitchen B's two.
  W(0, 0.6, kw, kh, 0.3, { shade }); W(0, 3.3, kw, kh, 0.3, { shade })
  for (let k = 0; k < 6; k++) W(0, 6 + 3 * k + (3 - sw) / 2, sw, sh, Math.max(0.1, 2.7 - sh), { shade })
  W(0, 24.3, kw, kh, 0.3, { shade }); W(0, 27.0, kw, kh, 0.3, { shade })
  // East: Kitchen B's side window (t = y), the corridor's end window.
  W(1, 1.8, kw, kh, 0.3); W(1, 6.3, 1.0, 1.5, 0.9)
  // North: B7 … B4 (t = 30 − x), the core's stair window, A7 … A4.
  for (const x of [27, 24, 21, 18]) W(2, 30 - x - 3 + 0.9, 1.2, 1.5, 0.9)
  W(2, 30 - 18 + 2.5, 1.0, 1.2, 1.2)
  for (const x of [9, 6, 3, 0]) W(2, 30 - x - 3 + 0.9, 1.2, 1.5, 0.9)
  // West: the corridor's end window (t = 14 − y), Kitchen A's side window.
  W(3, 6.4, 1.0, 1.5, 0.9); W(3, 10.2, kw, kh, 0.3)
  plan = { ...plan, blocks: [R(outline)], rooms: roomsOf(TYPICAL, typicalZone), windows: wins.splice(0), zones }

  // ─── Fabric (Fabric's Apply: a construction set on every room, then the types edited) ───────────────────────────
  const every = () => allRooms(plan).map((r) => r.id)
  for (let k = 0; k < floorsOf(plan).length; k++) { plan = onFloor(plan, k); plan = applySet(plan, setById('set_enhanced')!, plan.rooms.map((r) => r.id)) }
  const tId = (el: FabricType['element']) => plan.fabric_types.find((t) => t.template === 'set_enhanced' && t.element === el)?.id ?? plan.fabric_types.find((t) => t.element === el)!.id
  const editType = (tid: string, q: Partial<FabricType>) => { plan = { ...plan, fabric_types: plan.fabric_types.map((t) => (t.id === tid ? { ...t, ...q, template: null } : t)) } }
  const glazingId = tId('glazing')  // taken before editing: an edited type is no longer the set's
  editType(tId('wall'), { name: 'Rainscreen on SFS, mineral wool (U 0.18 typed)', u: o.wallU ?? 0.18 })
  // Windows: the enhanced set's triple glazing (g 0.35, the library's), U 1.2 typed over it.
  const opening = o.openable === null ? null : { style: 'side_hung' as const, openable_fraction: o.openable ?? 0.1, opening_angle_deg: 15, cd: 0.6 }
  editType(glazingId, { name: 'Triple glazing, aluminium, restricted to 100 mm (U 1.2 typed)', u: o.winU ?? 1.2, opening, trickle: o.mvhr === false ? { area_mm2: 5000, cd: 0.6, flow_mode: 'single_sided' } : null })
  if (o.winG != null) {
    // A g-value is a construction's, not typed (a finding): the library's glazing with the nearest g (0.35, 0.42, 0.55,
    // 0.72, 0.85), its U still typed over it.
    const G: Array<[number, string]> = [[0.35, 'triple_glazing'], [0.42, 'double_low_e'], [0.55, 'bridgwater_glazing'], [0.72, 'glazing_double_1990s'], [0.85, 'glazing_single_metal']]
    const near = G.reduce((b, x) => (Math.abs(x[0] - o.winG!) < Math.abs(b[0] - o.winG!) ? x : b))
    editType(glazingId, { construction: near[1] })
  }
  plan = { ...plan, fabric_types: plan.fabric_types.map((t) => (t.element === 'partition' ? { ...t, name: 'Plasterboard on studs (the library\'s block partition is the nearest)', construction: 'interior_wall_block_plastered' } : t.element === 'intermediate' ? t : t)) }
  if (!plan.fabric_types.some((t) => t.element === 'intermediate')) plan = { ...plan, fabric_types: [...plan.fabric_types, { id: 'f_intermediate', element: 'intermediate', name: 'Concrete floor slab between storeys', construction: 'interior_floor_ceiling', u: null }] }
  plan = onFloor(plan, 0)
  plan = {
    ...plan,
    building: { ...plan.building!, q50: o.q50 ?? 4, tb_multiplier: o.tbMultiplier ?? 1, exposure: 'exposed', terrain: 'urban', design_outdoor: 'heating_99_6', warm_up_w_per_m2: null },
  }

  // ─── Copy the typical floor up (Shape, "Copy floor up") ─────────────────────────────────────────────────────────
  if (UPPER > 1) plan = copyFloor(plan, 1, UPPER - 1)
  else if (UPPER < 1) throw new Error('at least one upper floor')
  plan = onFloor(plan, 0)
  void every

  // ─── Profiles (Profiles step): the project's own, after CIBSE TM59's (2017) assumptions ─────────────────────────
  const day = (xs: Array<[number, number, number]>, base = 0) => { const d = Array(24).fill(base); for (const [a, b, v] of xs) for (let h = a; h < b; h++) d[h] = v; return d }
  const every7 = (d: number[]) => ({ weekday: d, saturday: d, sunday: d })
  const own = (key: string, name: string, t: OwnProfile['schedule_type'], d: number[] | OwnProfile['day_types'], monthly: number[] | null = null): OwnProfile =>
    ({ key, name, schedule_type: t, from: null, day_types: Array.isArray(d) ? every7(d) : d, monthly_multipliers: monthly })
  // TM59 Table 2 (single bedroom): one person, 70 % gains 23:00–08:00 (asleep), 100 % 08:00–09:00 and 22:00–23:00,
  // out 09:00–22:00 … a student is in more: TM59's studio profile (in 100 % 09:00–22:00 at weekends) is not used; the
  // occupancy fraction below carries the 70 % asleep as the people present × 0.7.
  const PROFILES: OwnProfile[] = [
    own('cc_occ_bed', 'Student bedroom (TM59: asleep 23–08 at 70 %, in 08–09 and 22–23)', 'occupancy', day([[0, 8, 0.7], [8, 9, 1], [22, 23, 1], [23, 24, 0.7]])),
    own('cc_occ_kitchen', 'Cluster kitchen/living (TM59 living/kitchen: 09–22, busy at meals)', 'occupancy', day([[9, 12, 0.3], [12, 14, 0.6], [14, 18, 0.3], [18, 21, 0.9], [21, 22, 0.5]])),
    own('cc_occ_common', 'Ground floor common rooms (08–23)', 'occupancy', day([[8, 12, 0.2], [12, 17, 0.4], [17, 23, 0.7]])),
    own('cc_occ_low', 'Corridors, core, plant (passing)', 'occupancy', day([[7, 24, 0.05]])),
    // TM59: bedroom equipment 80 W peak 08:00–23:00, 10 W base; kitchen 450 W peak at 18–19, 110 W base.
    own('cc_eq_bed', 'Bedroom equipment (TM59: 80 W 08–23, 10 W otherwise)', 'equipment', day([[8, 23, 1]], 0.125)),
    own('cc_eq_kitchen', 'Kitchen equipment (TM59: cooking peak 18–19, fridges always)', 'equipment', day([[7, 9, 0.5], [12, 14, 0.5], [17, 18, 0.6], [18, 19, 1], [19, 20, 0.6]], 0.25)),
    own('cc_light_res', 'Lighting, evenings (TM59: 18–23)', 'lighting', day([[7, 8, 0.5], [18, 23, 1]])),
    own('cc_heat_bed', `Bedroom heating (${o.bedHeatC ?? 21} °C 07–23, 18 °C at night)`, 'heating_setpoint', day([[0, 7, 18], [7, 23, o.bedHeatC ?? 21], [23, 24, 18]])),
    own('cc_open_hours', 'Windows may open (any hour)', 'ventilation', day([[0, 24, 1]])),
  ]
  plan = { ...plan, own_profiles: PROFILES, profiles: [] }

  // ─── Spaces (Spaces' Apply: the Hotel use on every room, then each kind of room its own space type) ──────────────
  // There is no Student or Residential use in the library (a finding): Hotel is the nearest.
  const gains = (): Partial<SpaceType> => ({
    occupancy_rate: TODAY.occupancy_rate, sensible_w_per_person: TODAY.sensible_w_per_person, radiant_fraction: TODAY.gains_radiant_fraction,
    light_area_share: TODAY.area_share, light_gain_fraction: TODAY.gain_fraction, light_relationship: TODAY.lighting_relationship, daylight_factor: TODAY.daylight_factor,
    equip_area_share: TODAY.area_share, equip_gain_fraction: TODAY.gain_fraction, equip_relationship: TODAY.equipment_relationship, standby_factor: TODAY.standby_factor,
  })
  for (let k = 0; k < floorsOf(plan).length; k++) { plan = onFloor(plan, k); plan = applyUse(plan, useById('use_hotel')!, plan.rooms.map((r) => r.id), gains) }
  plan = onFloor(plan, 0)
  const sp = (b: string) => plan.spaces.find((s) => s.borrowed === b)!.id
  const editSpace = (sid: string, q: Partial<SpaceType>) => { plan = { ...plan, spaces: plan.spaces.map((s) => (s.id === sid ? { ...s, ...q } : s)) } }
  const copySpace = (from: string, nid: string, q: Partial<SpaceType>) => { plan = { ...plan, spaces: [...plan.spaces, { ...plan.spaces.find((s) => s.id === from)!, id: nid, ...q }] } }
  const BED = sp('hotel_bedroom'), COR = sp('hotel_corridor'), REC = sp('hotel_reception')
  const OPEN = o.openAbove === null || o.openable === null ? null : { rule: 'temperature' as const, open_above_c: o.openAbove ?? 22, open_fraction: 1, hours: 'cc_open_hours', controller: 'manual' as const }
  // Fresh air as demand: TM59/Approved Document F (2021) for an en-suite student room, 8 l/s; kitchens 13 l/s.
  editSpace(BED, {
    name: 'Student bedroom (en-suite)', occupancy: 'cc_occ_bed', people_basis: 'per_room', people_per_room: 1, people_per_m2: null,
    sensible_w_per_person: 75, lux: 150, lighting: 'cc_light_res', equipment: 'cc_eq_bed', equipment_w_per_m2: 80 / 18, equipment_baseload_w_per_m2: 0,
    equip_relationship: 'independent', light_relationship: 'independent', hot_water_basis: 'per_person', hot_water_litres: 45,
    heat_c: o.bedHeatC ?? 21, heat_profile: 'cc_heat_bed', cool_c: null, cool_profile: null, windows: OPEN,
    fresh_air_basis: 'per_room', fresh_air_l_s_room: 8, floor_finish: 'carpet', ceiling: 'exposed',
  })
  copySpace(BED, 's_kitchen', {
    name: 'Cluster kitchen/living', borrowed: null, use: 'public', occupancy: 'cc_occ_kitchen', people_basis: 'per_room', people_per_room: 7,
    lux: 300, equipment: 'cc_eq_kitchen', equipment_w_per_m2: 450 / 36, hot_water_basis: null, hot_water_litres: null, heat_c: 21, heat_profile: null,
    heat_hours: null, setback_c: null, fresh_air_basis: 'per_room', fresh_air_l_s_room: 13, floor_finish: 'hard',
  } as Partial<SpaceType>)
  editSpace(COR, {
    name: 'Corridor and core', occupancy: 'cc_occ_low', people_per_m2: 0.02, lux: 100, equipment: null, heat_c: 18, cool_c: null, heat_profile: null, cool_profile: null,
    equipment_w_per_m2: o.corridorPipeWm2 ?? 0, equipment_baseload_w_per_m2: o.corridorPipeWm2 ?? 0, equip_relationship: 'independent',
    windows: OPEN, floor_finish: 'hard', ceiling: 'exposed', hot_water_basis: null, hot_water_litres: null,
  })
  editSpace(REC, { name: 'Ground floor common rooms', occupancy: 'cc_occ_common', people_per_m2: 0.1, lux: 300, equipment_w_per_m2: 5, equipment_baseload_w_per_m2: 1, heat_c: 20, cool_c: null, heat_profile: null, cool_profile: null, windows: OPEN, fresh_air_basis: 'per_person', fresh_air_l_s_person: 10, floor_finish: 'hard', ceiling: 'exposed' })
  copySpace(REC, 's_gym', { name: 'Gym', people_per_m2: 0.15, sensible_w_per_person: 200, equipment_w_per_m2: 10 })
  copySpace(REC, 's_laundry', { name: 'Laundry', people_per_m2: 0.05, equipment_w_per_m2: 40, equipment_baseload_w_per_m2: 2, hot_water_basis: null, windows: OPEN })
  // A room nothing heats cannot be drawn (only a loft floats): the bike store and plant room are held at 5 °C (frost).
  // Finding: a glazing type opens or not for the whole building (rooms choose roof and floor types, not glazing), so the
  // plant room's louvre and the bike store's doors need a window rule too.
  copySpace(COR, 's_store', { name: 'Bike store (unheated, frost 5 °C)', windows: OPEN, heat_c: 5, lux: 50, equipment_w_per_m2: 0, equipment_baseload_w_per_m2: 0 })
  // The plant room holds the hot water cylinders and pipework: their standing loss, about 2 kW, as equipment.
  copySpace(COR, 's_plant', { name: 'Plant room (cylinders, 2 kW standing loss)', windows: OPEN, heat_c: 5, lux: 50, equipment_w_per_m2: 2000 / 36, equipment_baseload_w_per_m2: 2000 / 36 })
  const SPACE_OF = (name: string) =>
    /^Bedroom/.test(name) ? BED : /^Kitchen/.test(name) ? 's_kitchen' : /^Corridor|^Core|Ground corridor/.test(name) ? COR
      : name === 'Gym' ? 's_gym' : name === 'Laundry' ? 's_laundry' : name === 'Bike store' ? 's_store' : /^Plant/.test(name) ? 's_plant' : REC

  // ─── Systems (Systems step) ──────────────────────────────────────────────────────────────────────────────────────
  const systems: PlanSystem[] = [
    { id: 'y1', service: 'heating', name: 'Electric panel heaters (bedrooms, kitchens)', template: 'electric_panel_heating' },
    { id: 'y2', service: 'heating', name: 'ASHP on radiators (ground floor), 45/35 °C', template: 'ashp_heating', design_flow_c: 45, design_return_c: 35, capacity_kw: 40 },
    { id: 'y3', service: 'ventilation', name: 'MVHR, one unit per cluster (continuous, summer bypass)', template: 'mvhr_standard', flow: 0.5, schedule: null, runs: 'continuous', ...(o.bypass === false ? { bypass: false } : { bypass: true, bypass_above_c: o.bypassAboveC ?? 23, bypass_outdoor_min_c: 12 }) },
    { id: 'y4', service: 'dhw', name: 'Communal hot water, ASHP (COP 2.8) with cylinders', template: 'ashp_dhw', capacity_kw: 120, storage_litres: 6000 },
    { id: 'y5', service: 'lighting', name: 'LED', template: null, efficacy: 1.6 },
    { id: 'y6', service: 'heating', name: 'Frost protection panel heaters (bike store, plant)', template: 'electric_panel_heating' },
    { id: 'y7', service: 'heating', name: 'Corridor and core panel heaters', template: 'electric_panel_heating' },
    { id: 'y8', service: 'ventilation', name: 'Gym and laundry extract (07–23)', template: 'mev_standard', flow: 2, schedule: null, runs: 'continuous' },
  ]
  const emitter_types: EmitterType[] = [
    { id: 'e_panel_1k', name: 'Panel heater 1 kW (bedroom)', kind: 'electric', rated_output_w: 1000, radiant_fraction: 0.2, rated_flow_c: null, rated_return_c: null, rated_room_c: null, exponent_n: null },
    { id: 'e_panel_15', name: 'Panel heater 1.5 kW (kitchen, corridor)', kind: 'electric', rated_output_w: 1500, radiant_fraction: 0.2, rated_flow_c: null, rated_return_c: null, rated_room_c: null, exponent_n: null },
    { id: 'e_rad', name: 'Radiator K2 1400×600 at 45/35 (≈900 W)', kind: 'radiator', rated_output_w: 2300, radiant_fraction: 0.3, rated_flow_c: 75, rated_return_c: 65, rated_room_c: 20, exponent_n: 1.3 },
  ]
  const SYS_OF = (name: string): { s: NonNullable<PlanRoom['systems']>; e?: Array<[string, number]> } => {
    const vent = o.mvhr === false ? {} : { ventilation: 'y3' }
    if (/^Bedroom/.test(name)) return { s: { heating: 'y1', dhw: 'y4', lighting: 'y5', ...vent }, e: [['e_panel_1k', 1]] }
    if (/^Kitchen/.test(name)) return { s: { heating: 'y1', lighting: 'y5', ...vent }, e: [['e_panel_15', 2]] }
    if (/^Corridor$|^Core$/.test(name)) return { s: { heating: 'y7', lighting: 'y5' }, e: [['e_panel_15', name === 'Core' ? 2 : 2]] }
    if (/Ground corridor|Core \(/.test(name)) return { s: { heating: 'y2', lighting: 'y5' }, e: [['e_rad', 3]] }
    if (name === 'Bike store' || /^Plant/.test(name)) return { s: { heating: 'y6', lighting: 'y5' }, e: [['e_panel_1k', 1]] }
    if (name === 'Gym' || name === 'Laundry') return { s: { heating: 'y2', lighting: 'y5', dhw: 'y4', ventilation: 'y8' }, e: [['e_rad', 2]] }
    return { s: { heating: 'y2', lighting: 'y5', dhw: 'y4', ...vent }, e: [['e_rad', name === 'Common room' ? 6 : 3]] }
  }
  for (let k = 0; k < floorsOf(plan).length; k++) {
    plan = onFloor(plan, k)
    plan = { ...plan, rooms: plan.rooms.map((r) => { const x = SYS_OF(r.name); return { ...r, space: SPACE_OF(r.name), systems: x.s, ...(x.e ? { emitters: x.e.map(([type, count]) => ({ type, count })) } : {}) } }) }
  }
  plan = onFloor(plan, 0)
  // The Hotel use's space types no room was given (deleted on Spaces).
  const used = new Set(allRooms(plan).map((r) => r.space))
  plan = { ...plan, spaces: plan.spaces.filter((x) => used.has(x.id)) }
  plan = {
    ...plan, systems, emitter_types,
    dhw: { storage_c: 60, tap_c: 43, cold_c: 10, basis: null, litres: null, pump_w: 400, shape: 'follow_occupancy' },
    other_loads: [
      { id: 'ol1', kind: 'lift', name: 'Two passenger lifts (about 4,000 kWh a year each)', power_w: 900, runs: 'continuous', schedule: null },
      { id: 'ol2', kind: 'external_lighting', name: 'External lighting', power_w: 600, runs: 'dusk_to_dawn', schedule: null },
    ],
    controls: [
      { kind: 'system', ref: 'y1', controller: 'local', note: 'Panel heaters with their own thermostats and timers, capped by the operator' },
      { kind: 'system', ref: 'y2', controller: 'central_bms', note: null },
      { kind: 'ventilation', ref: 'y3', controller: 'local', note: 'Boost from the en-suite light switch (not modelled)' },
      { kind: 'lighting', ref: 'y5', controller: 'manual', note: null },
    ] satisfies PlanControl[],
  }
  plan = upgradePlan(plan)
  const first = buildDocument(plan)
  if (!first.ok) throw new Error(JSON.stringify(first.issues.slice(0, 20), null, 1))
  for (const x of plan.systems.filter((s) => s.service === 'heating' && s.template === 'ashp_heating')) {
    const d = defaultPumps(first.doc as Parameters<typeof defaultPumps>[0], `${x.service}_${x.id}`)
    if (!d) continue
    const [basis, value] = Object.entries(d.power)[0] as [NonNullable<PlanSystem['pumps']>['basis'], number]
    plan = { ...plan, systems: plan.systems.map((s) => (s.id === x.id ? { ...s, pumps: { basis, value, speed: d.speed, runs: d.runs, schedule: d.schedule_ref ?? null, default_from: d.default_from } } : s)) }
  }
  void setTypeOn; void setTypeOnRooms
  return plan
}

if (process.env.TOWER_WRITE) {
  const plan = buildTower()
  const built = buildDocument(plan)
  if (!built.ok) throw new Error(JSON.stringify(built.issues.slice(0, 20), null, 1))
  const root = path.resolve(__dirname, '..')
  const note = 'Worked example 4 (3 Dec 2026): "Calder Court", a made-up 14-storey student residential tower (30 × 14 m, 13 identical cluster floors copied up from one). Every typed value is an example input for the stress test, not a real building. Made by scripts/example_student_tower_plan.mts.'
  writeFileSync(path.join(root, 'docs/examples/student_tower.plan.json'), JSON.stringify({ _note: note, plan }) + '\n')
  console.log('totals', JSON.stringify(built.totals))
  console.log('notes:\n ' + built.notes.slice(0, 40).join('\n '))
}
