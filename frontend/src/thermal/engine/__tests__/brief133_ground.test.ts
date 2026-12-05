/**
 * Brief 133: ground floors by ISO 13370:2017 (thermal/engine/ground.ts).
 *
 * (a) Hand calculation. Each number below was worked separately from ground.ts, in Python from the standard's
 *     equations as written in docs/briefs/active/133_ground-iso13370.md (docs/audit/133/hand_calc.py), and pasted
 *     here as literals. Gate: equal to 1e-9 (relative).
 * Regression: a document on 'annual_mean_outdoor' gives exactly origin/main's numbers (taken at ab836e7).
 * The run: the equivalent construction's U is ISO 13370's U, its outer face follows the monthly virtual temperature,
 * the monthly estimate's floor line is ISO 13370's monthly heat flow, and the result carries one labelled `ground` block.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { ModelDocument } from '../../schema/model'
import { REFEREE_OPTIONS, runModel } from '../model'
import { runMonthly } from '../monthly'
import { parseEpw } from '../epw'
import type { Weather } from '../types'
import { MONTHLY_OPTIONS } from '../../../sim2/run/seam'
import {
  characteristicDimension, edgePsi, equivalentThickness, exposedPerimeter, monthlyHeatFlow, outdoorCycle, penetrationDepth, slabPeriodic, slabU, suspendedU,
  virtualTemperatures,
} from '../ground'
import { groundBox } from './groundBox'
import { toEnergyPlus } from '../../energyplus/toEnergyPlus'
import { groundNotes } from '../../../sim2/run/seam'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const exact = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(want)))
const ISO = (extra: Record<string, unknown> = {}) => ({ method: 'iso13370', floor_type: 'slab_on_ground', soil: 'clay_silt', wall_thickness_m: 0.3, ...extra })

describe('Brief 133 (a): ISO 13370 hand calculation, exact', () => {
  const lam = 1.5, rc = 3.0e6, w = 0.3
  it("case 1: slab 20 × 10 m, uninsulated (R_f 0.1), d_t < B'", () => {
    const B = characteristicDimension(200, 60)
    exact(B, 6.666666666666667)
    const dt = equivalentThickness(w, lam, 0.1)
    exact(dt, 0.7649999999999999)
    const u = slabU(lam, B, dt)
    expect(u.branch).toBe("d_t < B'")
    exact(u.u, 0.4623352054015181)
  })
  it("case 2: the same slab, R_f 5.0, d_t ≥ B'", () => {
    const dt = equivalentThickness(w, lam, 5.0)
    exact(dt, 8.115)
    const u = slabU(lam, characteristicDimension(200, 60), dt)
    expect(u.branch).toBe("d_t ≥ B'")
    exact(u.u, 0.13438853217858743)
  })
  it('case 3: 60 × 40 m, R_f 1.0, 1 m horizontal edge insulation R_n 1.0, 50 mm (Annex D)', () => {
    const B = characteristicDimension(2400, 200)
    exact(B, 24)
    const dt = equivalentThickness(w, lam, 1.0)
    exact(dt, 2.1149999999999998)
    const u0 = slabU(lam, B, dt).u
    exact(u0, 0.13938500682525876)
    const e = edgePsi(lam, dt, { orientation: 'horizontal', width_or_depth_m: 1, resistance_m2k_per_w: 1, thickness_m: 0.05 })
    exact(e.d_prime, 1.45)
    exact(e.psi, -0.06680682140662997)
    exact(u0 + (2 * e.psi) / B, 0.1338177717080396)
    const per = slabPeriodic({ lambda: lam, rho_c: rc, area_m2: 2400, perimeter_m: 200, d_t: dt, edge: { d_prime: e.d_prime, D: 1 } })
    exact(per.H_pe, 70.76542532573589)
  })
  it("case 4: periodic coefficients and January's heat flow for case 1 (θ̄_e 10, θ̂_e 6, τ January, θ_i 20)", () => {
    exact(penetrationDepth(lam, rc), 2.2390579955406924)
    const dt = 0.7649999999999999
    const per = slabPeriodic({ lambda: lam, rho_c: rc, area_m2: 200, perimeter_m: 60, d_t: dt, edge: null })
    exact(per.H_pi, 136.86230055785364) // review M3: A·λ/d_t·√(2/((1+δ/d_t)²+1)); was A·λ/δ·√(2/((1+d_t/δ)²+1))
    exact(per.H_pe, 45.549188049719206)
    exact(per.alpha_months, 1.023766033243024)
    exact(per.beta_months, 1.4000800892831384)
    const Hg = 0.4623352054015181 * 200
    exact(Hg, 92.46704108030363)
    const ext = { mean_c: 10, amplitude_k: 6, coldest_month: 1 }
    exact(monthlyHeatFlow(Hg, per.H_pe, per.beta_months, 20, ext, 1), 1127.7606024523259)
    exact(virtualTemperatures(Hg, per.H_pe, per.beta_months, ext)[0], 7.803647772475875)
    // Annex F: the virtual temperature carries the monthly flow, H_g (θ_i − θ_vi,m) = Φ_m, every month.
    const tv = virtualTemperatures(Hg, per.H_pe, per.beta_months, ext)
    for (let m = 1; m <= 12; m++) exact(Hg * (20 - tv[m - 1]), monthlyHeatFlow(Hg, per.H_pe, per.beta_months, 20, ext, m))
  })
  it('H2: case 1 and case 4 equal an independent implementation (EURAC pybuildingenergy 2.4.0, docs/audit/133/pbe_crosscheck.py)', () => {
    // Values printed by pbe_crosscheck.py from pybuildingenergy's own expressions (ISO d_t, ISO δ and β passed in).
    const B = characteristicDimension(200, 60), dt = equivalentThickness(0.3, lam, 0.1)
    exact(slabU(lam, B, dt).u, 0.4623352054015181)
    exact(slabU(lam, B, equivalentThickness(0.3, lam, 5.0)).u, 0.13438853217858743)
    const per = slabPeriodic({ lambda: lam, rho_c: rc, area_m2: 200, perimeter_m: 60, d_t: dt, edge: null })
    exact(per.H_pi, 136.86230055785362)
    exact(per.H_pe, 45.549188049719206)
    const Hg = slabU(lam, B, dt).u * 200, ext = { mean_c: 10, amplitude_k: 6, coldest_month: 1 }
    const phi = [1127.760602, 1191.991002, 1184.593065, 1107.549062, 981.502873, 840.228471, 721.580219, 657.34982, 664.747757, 741.791759, 867.837949, 1009.11235]
    const tvi = [7.803648, 7.109018, 7.189024, 8.022229, 9.385376, 10.913211, 12.196352, 12.890982, 12.810976, 11.977771, 10.614624, 9.086789]
    const tv = virtualTemperatures(Hg, per.H_pe, per.beta_months, ext)
    for (let m = 1; m <= 12; m++) {
      expect(Math.abs(monthlyHeatFlow(Hg, per.H_pe, per.beta_months, 20, ext, m) - phi[m - 1])).toBeLessThan(1e-6)
      expect(Math.abs(tv[m - 1] - tvi[m - 1])).toBeLessThan(1e-6)
    }
  })
  it('case 5: suspended floor (7.2): h 0.3, U_w 1.5, ε 0.003, v 4, f_w 0.05, U_f 1.0', () => {
    const s = suspendedU({ lambda: lam, b_prime: characteristicDimension(200, 60), w_m: w, r_deck: 0.6599999999999999, v_m_s: 4,
      s: { void_height_m: 0.3, void_wall_u_w_per_m2k: 1.5, vent_area_per_perimeter_m2_per_m: 0.003, wind_speed_m_s: 4, wind_shield_factor: 0.05, void_ground_resistance_m2k_per_w: 0 } })
    exact(s.u_f, 1.0)
    exact(s.d_g, 0.615)
    exact(s.u_g, 0.4949578620422463)
    exact(s.u_x, 0.26549999999999996)
    exact(s.u, 0.43196595524306697)
  })
  it('exposed perimeter: two rooms side by side lose their shared wall; an L of three loses both', () => {
    expect(exposedPerimeter([[[0, 0], [20, 0], [20, 10], [0, 10]]])).toBeCloseTo(60, 9)
    expect(exposedPerimeter([[[0, 0], [10, 0], [10, 10], [0, 10]], [[10, 0], [20, 0], [20, 10], [10, 10]]])).toBeCloseTo(60, 9)
    // A part-shared wall: the second room is only 6 m deep along the 10 m wall.
    expect(exposedPerimeter([[[0, 0], [10, 0], [10, 10], [0, 10]], [[10, 0], [16, 0], [16, 6], [10, 6]]])).toBeCloseTo(40 + 24 - 12, 9)
  })
})

describe('Brief 133: the run and the monthly estimate', () => {
  let W: Weather
  beforeAll(async () => { W = await parseEpw(new Uint8Array(fs.readFileSync(repo('validation/fixtures/weather/USA_IL_Chicago-OHare.Intl.AP.725300_TMY3.epw')))) })

  it("regression: 'annual_mean_outdoor' gives exactly origin/main's numbers (ab836e7)", () => {
    const want = { near_adiabatic: [36336.23805888208, 55372.23965129348], ordinary: [49942.77619307972, 73404.3799902917] } as const
    for (const walls of ['near_adiabatic', 'ordinary'] as const) {
      const { doc, lib } = groundBox({ W: 20, D: 10, insulation_m: 0, walls, ground: { method: 'annual_mean_outdoor' } })
      const r = runModel(doc, W, lib, REFEREE_OPTIONS)
      expect(r.zones[0].annual.heating_kwh).toBe(want[walls][0])
      expect(r.ground).toBeUndefined()
      // The instant estimate as it was at ab836e7: ISO's fixed outside film (PR 86 made the product's the run's DOE-2 film, Linzie 3 Dec).
      expect(runMonthly(doc, W, lib, { ...MONTHLY_OPTIONS, outside_film: 'iso6946' }).zones[0].heating_kwh).toBe(want[walls][1])
    }
  })

  it('the schema takes the new method as optional and refuses an unknown soil', () => {
    const { doc } = groundBox({ W: 20, D: 10, insulation_m: 0, walls: 'ordinary', ground: ISO() })
    expect(doc.building.site.ground).toMatchObject({ method: 'iso13370', exposed_perimeter_m: null, edge_insulation: null, suspended: null })
    const bad = JSON.parse(JSON.stringify(doc)); bad.building.site.ground.soil = 'peat'
    expect(ModelDocument.safeParse(bad).success).toBe(false)
  })

  it("the hourly run: the floor's U is ISO 13370's, its outer face follows θ_vi,m, labelled", () => {
    const { doc, lib } = groundBox({ W: 20, D: 10, insulation_m: 0, walls: 'near_adiabatic', ground: ISO() })
    const r = runModel(doc, W, lib, REFEREE_OPTIONS)
    const g = r.ground!
    expect(g.label).toBe("ISO 13370, B' = 6.7 m, clay or silt (Table 7)")
    expect(g.perimeter_source).toBe('geometry')
    expect(g.exposed_perimeter_m).toBeCloseTo(60, 9)
    const f = g.floors[0]
    const el = r.zones[0].conductances.elements.find((e) => e.surface_id === 'slab')!
    expect(el.u_w_per_m2k).toBeCloseTo(f.u_iso_w_per_m2k, 9)
    // The floor's own R_f from its layers (concrete 0.15/1.4, screed 0.05/1.15), d_t and U from the hand formula.
    const rf = 0.15 / 1.4 + 0.05 / 1.15
    expect(f.r_floor_m2k_per_w).toBeCloseTo(rf, 9)
    const ext = outdoorCycle(W)
    expect(f.u_iso_w_per_m2k).toBeCloseTo(slabU(1.5, 200 / 30, 0.3 + 1.5 * (0.17 + rf + 0.04)).u, 12)
    expect(f.theta_virtual_c.reduce((s, x) => s + x, 0) / 12).toBeCloseTo(ext.mean_c, 9)
    expect(f.soil_layer_m).toBe(0.5)
    // 1/U = R_si + R_f + R_soil + R_vi.
    expect(0.17 + rf + 0.5 / 1.5 + f.r_virtual_m2k_per_w).toBeCloseTo(1 / f.u_iso_w_per_m2k, 9)
    // Rule 9: the zone's breakdown still closes.
    const lines = r.zones[0].breakdown
    const gross = lines.reduce((t, l) => t + Math.abs(l.kwh), 0)
    expect(Math.abs(lines.reduce((t, l) => t + l.kwh, 0))).toBeLessThan(1e-6 * gross)
  })

  it("the monthly estimate's floor line is ISO 13370's monthly heat flow (θ_set 20)", () => {
    const { doc, lib } = groundBox({ W: 20, D: 10, insulation_m: 0, walls: 'near_adiabatic', ground: ISO() })
    const r = runModel(doc, W, lib, REFEREE_OPTIONS)
    const m = runMonthly(doc, W, lib, MONTHLY_OPTIONS)
    const f = r.ground!.floors[0]
    const ext = outdoorCycle(W)
    let iso = 0
    for (let k = 1; k <= 12; k++) iso += monthlyHeatFlow(f.h_g_w_per_k, f.h_pe_w_per_k, f.beta_months!, 20, ext, k) * ext.hours[k - 1] / 1000
    const line = m.zones[0].breakdown.find((l) => l.surface_id === 'slab' && l.term === 'conduction')!
    expect(Math.abs(-line.kwh - iso) / iso).toBeLessThan(1e-9)
    expect(m.notes.some((n) => n.includes("ISO 13370, B' = 6.7 m"))).toBe(true)
  })

  it('a stated perimeter, edge insulation and a suspended floor run; basements and basement walls are refused by name', () => {
    const run = (ground: Record<string, unknown>) => runModel(groundBox({ W: 20, D: 10, insulation_m: 0.1, walls: 'ordinary', ground }).doc, W, groundBox({ W: 20, D: 10, insulation_m: 0.1, walls: 'ordinary', ground }).lib, REFEREE_OPTIONS)
    const stated = run(ISO({ exposed_perimeter_m: 40 }))
    expect(stated.ground!.perimeter_source).toBe('stated')
    expect(stated.ground!.b_prime_m).toBeCloseTo(10, 9)
    const edge = run(ISO({ edge_insulation: { orientation: 'vertical', width_or_depth_m: 0.6, resistance_m2k_per_w: 2, thickness_m: 0.06 } }))
    expect(edge.ground!.edge_insulation!.psi_w_per_mk).toBeLessThan(0)
    const plain = run(ISO())
    expect(edge.ground!.floors[0].u_iso_w_per_m2k).toBeLessThan(plain.ground!.floors[0].u_iso_w_per_m2k)
    const susp = run(ISO({ floor_type: 'suspended', suspended: { void_height_m: 0.4, void_wall_u_w_per_m2k: 1.7, vent_area_per_perimeter_m2_per_m: 0.0015, wind_speed_m_s: null, wind_shield_factor: 0.05, void_ground_resistance_m2k_per_w: 0 } }))
    expect(susp.ground!.label).toContain('suspended')
    expect(susp.ground!.floors[0].soil_layer_m).toBe(0)
    expect(susp.ground!.not_modelled.some((s) => s.includes('suspended'))).toBe(true)
    expect(groundNotes(susp)[0]).toMatch(/held at the annual mean outdoor temperature, [0-9.]+ °C, all year \(suspended floor: steady part only\)/)
    expect(() => run(ISO({ floor_type: 'heated_basement' }))).toThrow(/building\.site\.ground\.floor_type: basements/)
    const { doc, lib } = groundBox({ W: 20, D: 10, insulation_m: 0.1, walls: 'ordinary', ground: ISO() })
    doc.surfaces.find((s) => s.id === 'slab')!.tilt_deg = 90
    expect(() => runModel(doc, W, lib, REFEREE_OPTIONS)).toThrow(/surfaces\[5\]\.tilt_deg: .*basement wall/)
  })

  it("the wall thickness w is read from the ground floor's outside walls when not stated", () => {
    const { doc, lib } = groundBox({ W: 20, D: 10, insulation_m: 0, walls: 'ordinary', ground: ISO({ wall_thickness_m: null }) })
    const r = runModel(doc, W, lib, REFEREE_OPTIONS)
    expect(r.ground!.wall_thickness_source).toBe('outside walls')
    expect(r.ground!.wall_thickness_m).toBeCloseTo(0.26, 9)
  })

  it("the EnergyPlus translation: the run's equivalent floor against the monthly virtual temperature, warmed up for the soil", () => {
    const { doc, lib } = groundBox({ W: 20, D: 10, insulation_m: 0.1, walls: 'ordinary', ground: ISO() })
    const r = runModel(doc, W, lib, REFEREE_OPTIONS)
    const ep = toEnergyPlus(doc, W, lib, r).epjson as any
    expect(ep['Site:GroundTemperature:BuildingSurface']).toBeUndefined()
    const floor = Object.values(ep['BuildingSurface:Detailed']).find((x: any) => x.outside_boundary_condition === 'OtherSideCoefficients') as any
    const osc = ep['SurfaceProperty:OtherSideCoefficients'][floor.outside_boundary_condition_object]
    expect(osc.combined_convective_radiative_film_coefficient).toBe(0)
    const sch = ep['Schedule:Compact'][osc.constant_temperature_schedule_name].data.filter((d: any) => typeof d.field === 'number').map((d: any) => d.field)
    expect(sch).toEqual(r.ground!.floors[0].theta_virtual_c.map((x) => Math.round(x * 1e6) / 1e6))
    // The construction's resistance is the run's: 1/U − R_si.
    const c = ep.Construction[floor.construction_name]
    const names = [c.outside_layer, ...Object.keys(c).filter((k) => k.startsWith('layer_')).map((k) => c[k])]
    const R = names.reduce((t: number, n: string) => t + (ep['Material:NoMass']?.[n]?.thermal_resistance ?? ep.Material[n].thickness / ep.Material[n].conductivity), 0)
    expect(R).toBeCloseTo(1 / r.ground!.floors[0].u_iso_w_per_m2k - 0.17, 4)
    expect((Object.values(ep.Building)[0] as any).minimum_number_of_warmup_days).toBeGreaterThanOrEqual(25)
    // The results panel's label reads the run's one ground block.
    expect(groundNotes(r)[0]).toMatch(/^Ground floor: ISO 13370, B' = 6\.7 m, clay or silt \(Table 7\); exposed perimeter 60\.0 m \(from the drawing\)/)
    // Today's method: unchanged, the weather file's mean on every month.
    const t = groundBox({ W: 20, D: 10, insulation_m: 0.1, walls: 'ordinary', ground: { method: 'annual_mean_outdoor' } })
    const ept = toEnergyPlus(t.doc, W, t.lib, runModel(t.doc, W, t.lib, REFEREE_OPTIONS)).epjson as any
    expect(Object.values(ept['Site:GroundTemperature:BuildingSurface'])).toHaveLength(1)
    expect(ept['SurfaceProperty:OtherSideCoefficients']).toBeUndefined()
  })
})
