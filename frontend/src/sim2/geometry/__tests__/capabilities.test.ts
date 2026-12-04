/**
 * Inputs for Briefs 130, 132, 135, 136, 137 and 138 (capabilities.ts): what is typed on the plan reaches the model
 * document exactly, nothing is filled in, an incomplete item is left out with a note, and a plan with none of them
 * builds exactly the document it built before.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildDocument } from '../toDocument'
import { upgradePlan, type Plan } from '../plan'
import { placedFootprint, buildingCentre, newCurve, newDaylight, newMoisture, newPipe } from '../capabilities'
import { ModelDocument } from '../../../thermal/schema/model'

const repo = (p: string) => new URL(`../../../../../${p}`, import.meta.url)
const school = (): Plan => upgradePlan(JSON.parse(fs.readFileSync(repo('docs/examples/extended_school.plan.json'), 'utf8')).plan)
const build = (p: Plan) => {
  const b = buildDocument(p)
  if (!b.ok) throw new Error(JSON.stringify(b.issues))
  return { doc: ModelDocument.parse(b.doc), raw: b.doc as any, notes: b.notes }
}
const sys = (p: Plan, id: string) => p.systems.find((s) => s.id === id)!
const group = (d: any, id: string) => d.system_groups.find((g: any) => g.id === id)

describe('capability inputs: nothing stated, nothing changed', () => {
  it('the three example plans build the same document as before (no new fields anywhere)', () => {
    for (const f of ['extended_school', 'community_centre', 'rwgc_clubhouse']) {
      const p = upgradePlan(JSON.parse(fs.readFileSync(repo(`docs/examples/${f}.plan.json`), 'utf8')).plan)
      const d = buildDocument(p).doc as any
      expect(d.interzone_air).toBeUndefined()
      for (const g of d.system_groups) for (const k of ['performance', 'store_loss', 'pipework', 'daylight_control', 'occupancy_factor_fo']) expect(k in g).toBe(false)
      for (const z of d.zones) { expect('moisture' in z).toBe(false); expect('daylight' in z).toBe(false) }
    }
  })
})

describe('Brief 130: performance curve on the system', () => {
  it('a chiller table and a heat pump table reach the document; the heat pump\'s source is the one chosen', () => {
    const p = school()
    sys(p, 'y4').performance = { ...newCurve('chiller'), ch_points: [[20, 5.0], [25, 4.4], [30, 3.8], [35, 3.2]].map(([t, e]) => ({ outdoor_c: t, eer: e, capacity_kw: 28 })), delivers_to: 'air', min_modulation_ratio: 0.25 }
    sys(p, 'y3').performance = { ...newCurve('heat_pump'), heat_source: 'ambient_air', by: 'points', hp_points: [[-7, 2.4, 22], [2, 3.0, 25], [7, 3.6, 28], [12, 4.2, 30]].map(([s, c, k]) => ({ source_c: s, flow_c: 20, cop: c, capacity_kw: k })), delivers_to: 'air', min_modulation_ratio: 0.25, cd: 0.3 }
    const { raw } = build(p)
    expect(group(raw, 'cooling_y4').performance).toEqual({ kind: 'chiller', points: [{ outdoor_c: 20, eer: 5, capacity_kw: 28 }, { outdoor_c: 25, eer: 4.4, capacity_kw: 28 }, { outdoor_c: 30, eer: 3.8, capacity_kw: 28 }, { outdoor_c: 35, eer: 3.2, capacity_kw: 28 }], delivers_to: 'air', min_modulation_ratio: 0.25, cd: null })
    const hp = group(raw, 'heating_y3')
    expect(hp.source).toBe('ambient_air')
    expect(hp.performance).toMatchObject({ kind: 'heat_pump', library: null, flow_curve: null, source_c: null, delivers_to: 'air', min_modulation_ratio: 0.25, cd: 0.3 })
    expect(hp.performance.points).toHaveLength(4)
  })
  it('a library curve with weather compensation; an incomplete curve is left out with a note', () => {
    const p = school()
    sys(p, 'y1').performance = { ...newCurve('heat_pump'), heat_source: 'ambient_air', by: 'library', library: 'ruhnau2019_ashp', flow_curve: { outdoor_lo_c: -3, flow_at_lo_c: 50, outdoor_hi_c: 15, flow_at_hi_c: 35 }, delivers_to: 'water', min_modulation_ratio: 0.3 }
    sys(p, 'y4').performance = { ...newCurve('chiller'), ch_points: [{ outdoor_c: 30, eer: null, capacity_kw: 20 }], delivers_to: 'air', min_modulation_ratio: 0.25 }
    const { raw, notes } = build(p)
    expect(group(raw, 'heating_y1').performance).toMatchObject({ kind: 'heat_pump', points: null, library: 'ruhnau2019_ashp', flow_curve: { outdoor_lo_c: -3, flow_at_lo_c: 50, outdoor_hi_c: 15, flow_at_hi_c: 35 } })
    expect('performance' in group(raw, 'cooling_y4')).toBe(false)
    expect(notes.some((n) => /chiller curve needs every point/.test(n))).toBe(true)
  })
})

describe('Brief 132: store loss and pipework', () => {
  it('as typed, in their rooms, with the schedule written as a profile', () => {
    const p = school()
    sys(p, 'y7').store_loss = { by: 'declared', declared_kwh_per_24h: 2.5, location: { kind: 'zone', zone_id: 'z12' } }
    sys(p, 'y1').pipework = [
      { ...newPipe('p1', 1), label: 'Corridor flow and return', location: { kind: 'zone', zone_id: 'z10' }, length: 60, water_c: 70, w_per_m_k: 0.25, runs: 'continuous', season_months: [12, 1, 2, 3, 4, 10, 11] },
      { ...newPipe('p2', 2), location: { kind: 'fixed', ambient_c: 10 }, length: 12, water_c: 60, loss_by: 'pipe', outside_diameter_mm: 28, insulation_mm: 25, conductivity_w_mk: 0.035, emissivity: 0.9, runs: 'schedule', schedule: 'school_ventilation_day' },
    ]
    const { raw } = build(p)
    expect(raw.profiles.some((x: any) => x.id === 'school_ventilation_day' && x.kind === 'schedule')).toBe(true)
    expect(group(raw, 'dhw_y7').store_loss).toEqual({ loss: { declared_kwh_per_24h: 2.5 }, location: { kind: 'zone', zone_id: 'z12' }, default_from: null })
    expect(group(raw, 'heating_y1').pipework).toEqual([
      { id: 'p1', label: 'Corridor flow and return', location: { kind: 'zone', zone_id: 'z10' }, length: { m: 60 }, water_c: 70, loss: { w_per_m_k: 0.25 }, runs: 'continuous', schedule_ref: null, season_months: [1, 2, 3, 4, 10, 11, 12], default_from: null },
      { id: 'p2', label: 'Pipe run 2', location: { kind: 'fixed', ambient_c: 10 }, length: { m: 12 }, water_c: 60, loss: { outside_diameter_mm: 28, insulation_mm: 25, conductivity_w_mk: 0.035, emissivity: 0.9 }, runs: 'schedule', schedule_ref: 'school_ventilation_day', season_months: null, default_from: null },
    ])
  })
  it('a run without its length is left out with a note', () => {
    const p = school()
    sys(p, 'y1').pipework = [{ ...newPipe('p1', 1), location: { kind: 'outdoor' }, water_c: 70, w_per_m_k: 0.3, runs: 'continuous' }]
    const { raw, notes } = build(p)
    expect('pipework' in group(raw, 'heating_y1')).toBe(false)
    expect(notes.some((n) => /pipe run "Pipe run 1" needs its length/.test(n))).toBe(true)
  })
})

describe('Brief 135: moisture on the space, coil on the cooling system', () => {
  it('each zone of the space type takes its moisture, and its cooling system\'s coil', () => {
    const p = school()
    const ict = p.spaces.find((s) => p.rooms.some((r) => r.zone === 'z14' && r.space === s.id))!
    ict.moisture = { ...newMoisture(), people_activity: 'seated_very_light_work', sources: [{ id: 'm1', label: 'Kettle', g_per_h: 50, schedule: null }], dehumidify: { control: 'max_rh', value: 60 }, humidify_min_rh: 30 }
    sys(p, 'y4').coil_supply_c = 13
    const { raw } = build(p)
    const z = raw.zones.find((x: any) => x.id === 'z14')
    expect(z.moisture).toEqual({ people_activity: 'seated_very_light_work', sources: [{ id: 'm1', label: 'Kettle', g_per_h: 50, schedule_ref: null }], capacitance_multiplier: null, dehumidify: { control: 'max_rh', max_rh_pct: 60 }, humidify: { min_rh_pct: 30 }, cooling_coil_supply_c: 13 })
  })
})

describe('Brief 137: daylight on the space (with the drawing) and dimming on the lighting system', () => {
  it('the room\'s window wall, depth, sill and head from the drawing; the rest as typed', () => {
    const p = school()
    const cls = p.spaces.find((s) => p.rooms.some((r) => r.zone === 'z3' && r.space === s.id))!
    cls.daylight = { ...newDaylight(), working_plane_m: 0.8, floor_reflectance: 0.2, wall_reflectance: 0.5, ceiling_reflectance: 0.7, ground_reflectance: 0.2, vt: 0.7, maintenance_factor: 0.9, obstruction_deg: 0, points: 'two' }
    const lit = p.systems.find((s) => s.id === p.rooms.find((r) => r.zone === 'z3')!.systems!.lighting)!
    lit.dimming = { kind: 'continuous', setpoint_by: 'lux', lux: 300, min_power_fraction: 0.3, min_light_fraction: 0.2, steps: null }
    lit.occupancy_fo = 0.9
    const { raw } = build(p)
    const z = raw.zones.find((x: any) => x.id === 'z3')
    // Classroom 1: 60 m², one south wall 8 m long (17.5 + 8.1 m² ÷ 3.2 m); its windows' sills and heads in the plan.
    expect(z.daylight.window_surface_ids).toEqual(['z3_glazing_1'])
    expect(z.daylight.depth_m).toBeCloseTo(7.5, 3)
    expect(z.daylight.reference_points).toEqual([{ depth_m: 2.5, fraction: 0.5 }, { depth_m: 5, fraction: 0.5 }])
    expect(z.daylight).toMatchObject({ working_plane_m: 0.8, obstruction_deg: 0, reflectance: { floor: 0.2, walls: 0.5, ceiling: 0.7 }, ground_reflectance: 0.2, visible_transmittance: { stated: 0.7 }, maintenance_factor: 0.9 })
    expect(z.daylight.head_m).toBeGreaterThan(z.daylight.sill_m)
    const g = group(raw, `lighting_${lit.id}`)
    expect(g.daylight_control).toEqual({ kind: 'continuous', setpoint: { lux: 300 }, min_power_fraction: 0.3, min_light_fraction: 0.2 })
    expect(g.occupancy_factor_fo).toBe(0.9)
  })
})

describe('Brief 138: openings between rooms', () => {
  it('a door and a transfer, as typed; the hours written as a profile', () => {
    const p = school()
    p.between_rooms = [
      { id: 'o1', label: 'Classroom 1 door', kind: 'door', zone_a: 'z3', zone_b: 'z10', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 0.5, hours: 'always_on' },
      { id: 'o2', label: 'WC transfer', kind: 'transfer', zone_a: 'z10', zone_b: 'z9', transfer: { from: 'a', flow_ls: 20, hours: 'always_on', balance: 'returns' } },
      { id: 'o3', label: 'Not finished', kind: 'grille', zone_a: 'z3', zone_b: null },
    ]
    const { raw, notes } = build(p)
    expect(raw.interzone_air).toEqual([
      { id: 'o1', label: 'Classroom 1 door', kind: 'door', zone_a: 'z3', zone_b: 'z10', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 0.5, hours_ref: 'always_on' },
      { id: 'o2', label: 'WC transfer', kind: 'transfer', zone_a: 'z10', zone_b: 'z9', transfer: { from_zone: 'z10', flow_ls: 20, hours_ref: 'always_on', balance: 'returns' } },
    ])
    expect(notes.some((n) => /"Not finished": choose the two rooms/.test(n))).toBe(true)
  })
})

describe('Brief 136: obstructions placed by distance and bearing', () => {
  it('a block 20 m due south, 60 m wide and 10 m deep, is a rectangle centred 20 m south of the building', () => {
    const p = school()
    const c = buildingCentre(p)
    const fp = placedFootprint({ distance_m: 20, bearing_deg: 180, width_m: 60, depth_m: 10, centre: c })
    expect(fp).toHaveLength(4)
    const xs = fp.map((q) => q[0]), ys = fp.map((q) => q[1])
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(60, 3)
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(10, 3)
    expect((Math.max(...ys) + Math.min(...ys)) / 2).toBeCloseTo(c[1] - 20, 3)
    p.obstructions = { self_shading: true, blocks: [{ id: 'b1', label: 'Flats', footprint: fp, bottom_m: 0, top_m: 12, place: { distance_m: 20, bearing_deg: 180, width_m: 60, depth_m: 10, centre: c } }], trees: [{ id: 't1', footprint: [], bottom_m: 2, top_m: 8, transmittance_summer: 0.2, transmittance_winter: 0.6, summer_months: [5, 6, 7, 8, 9] }] }
    const { raw, notes } = build(p)
    expect(raw.obstructions).toEqual({ self_shading: true, blocks: [{ id: 'b1', label: 'Flats', footprint: fp, bottom_m: 0, top_m: 12 }], trees: [] })
    expect(notes.some((n) => /t1: needs its distance/.test(n))).toBe(true)
  })
})
