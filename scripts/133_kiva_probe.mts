/**
 * Brief 133 review (H2): one layer deeper into the large insulated slab's gap to Foundation:Kiva. Diagnostic only, no
 * gate and nothing tuned: each variant changes one thing in Kiva's set-up from the referee's 'iso_boundary' case
 * (scripts/133_ground_referee.mts: ZeroFlux at 40 m, far field 40 m, grade without sun or long-wave) and reports the
 * floor's annual heat loss against ISO 13370's hand value for the same slab.
 *
 * Run from frontend/:  npx vite-node ../scripts/133_kiva_probe.mts <weather.epw> <out.json> [<runs dir>]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseEpw } from '../frontend/src/thermal/engine/epw'
import { runModel } from '../frontend/src/thermal/engine/model'
import { monthlyHeatFlow, outdoorCycle } from '../frontend/src/thermal/engine/ground'
import { toEnergyPlus } from '../frontend/src/thermal/energyplus/toEnergyPlus'
import { QUARTER_HOUR_OPTIONS } from '../frontend/src/sim2/run/seam'
import { groundBox, type GroundBoxOptions } from '../frontend/src/thermal/engine/__tests__/groundBox'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const [epwPath, outPath, runsArg] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-133-probe')
const epwText = readFileSync(epwPath, 'utf8')
const W = await parseEpw(new Uint8Array(readFileSync(epwPath)))
const ext = outdoorCycle(W)
const ISO = { method: 'iso13370', floor_type: 'slab_on_ground', soil: 'clay_silt', wall_thickness_m: 0.3 }
const SOIL = { lambda: 1.5, density: 1500, cp: 2000 }
const FLOOR_VAR = 'Surface Inside Face Conduction Heat Transfer Energy'

interface Variant { far_field_m?: number; deep_m?: number; years?: number; insulation_below?: boolean; min_cell_m?: number }

async function kivaRun(label: string, epjson: any, schedules_csv: string, floorName: string, years: number) {
  epjson['Output:Variable'] ??= {}
  epjson['Output:Variable']['Output:Variable floor'] = { key_value: floorName, variable_name: FLOOR_VAR, reporting_frequency: 'Hourly' }
  if (years > 1) {
    const rp = epjson.RunPeriod.Year
    delete rp.day_of_week_for_start_day
    rp.begin_year = 2021; rp.end_year = 2021 + years - 1
  }
  const dir = path.join(runs, label)
  try { await runEnergyPlus({ epjson, schedules_csv, epw: epwText }, dir) } catch (e) { if (years === 1) throw e }
  const j = JSON.parse(readFileSync(path.join(dir, 'eplusout_hourly.json'), 'utf8'))
  const col = j.Cols.findIndex((c: any) => c.Variable.toUpperCase() === `${floorName.toUpperCase()}:${FLOOR_VAR.toUpperCase()}`)
  const rows = j.Rows.slice(-8760)
  const monthly = new Array(12).fill(0)
  for (const r of rows) monthly[Number(Object.keys(r)[0].slice(0, 2)) - 1] += -(Object.values(r)[0] as number[])[col] / 3.6e6
  // Each simulated year's total, kWh (a multi-year run repeats the weather file; the last year is the one reported).
  const by_year: number[] = []
  j.Rows.forEach((r: any, i: number) => { const y = Math.floor(i / 8760); by_year[y] = (by_year[y] ?? 0) - (Object.values(r)[0] as number[])[col] / 3.6e6 })
  return { rows: j.Rows.length, monthly, by_year: by_year.map(Math.round) }
}

function kiva(epjson: any, floorName: string, P: number, nLayers: number, dims: { W: number; D: number }, v: Variant) {
  const e = structuredClone(epjson)
  const s = e['BuildingSurface:Detailed'][floorName]
  const p = s.vertices.map((q: any) => [q.vertex_x_coordinate, q.vertex_y_coordinate, q.vertex_z_coordinate])
  const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]), len = (a: number[]) => Math.hypot(...a)
  const e1 = sub(p[1], p[0]), e3 = sub(p[3], p[0])
  const u1 = e1.map((x) => x / len(e1)), u3 = e3.map((x) => x / len(e3))
  const corner = (a: number, b: number) => p[0].map((x: number, i: number) => x + a * u1[i] + b * u3[i])
  s.vertices = [corner(0, 0), corner(dims.W, 0), corner(dims.W, dims.D), corner(0, dims.D)].map((q) => ({ vertex_x_coordinate: q[0], vertex_y_coordinate: q[1], vertex_z_coordinate: q[2] }))
  const cons = e.Construction[s.construction_name]
  const names = [cons.outside_layer, ...Object.keys(cons).filter((k) => k.startsWith('layer_')).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6))).map((k) => cons[k])]
  let own: string[] = names.slice(names.length - nLayers)
  // Layers outside first: concrete, insulation, screed. 'insulation_below' puts the insulation outside the concrete.
  if (v.insulation_below && own.length === 3) own = [own[1], own[0], own[2]]
  e.Construction.kiva_floor = Object.fromEntries(own.map((n, i) => [i === 0 ? 'outside_layer' : `layer_${i + 1}`, n]))
  s.construction_name = 'kiva_floor'
  s.outside_boundary_condition = 'Foundation'
  s.outside_boundary_condition_object = 'slab_foundation'
  delete e['SurfaceProperty:OtherSideCoefficients']
  e.Material.kiva_wall = { roughness: 'MediumRough', thickness: 0.3, conductivity: SOIL.lambda, density: SOIL.density, specific_heat: SOIL.cp }
  e.Construction.kiva_wall_c = { outside_layer: 'kiva_wall' }
  e['Foundation:Kiva:Settings'] = { 'Foundation:Kiva:Settings 1': {
    soil_conductivity: SOIL.lambda, soil_density: SOIL.density, soil_specific_heat: SOIL.cp, ground_solar_absorptivity: 0, ground_thermal_absorptivity: 0,
    deep_ground_boundary_condition: 'ZeroFlux', deep_ground_depth: v.deep_m ?? 40, far_field_width: v.far_field_m ?? 40,
    ...(v.min_cell_m ? { minimum_cell_dimension: v.min_cell_m } : {}),
  } }
  e['Foundation:Kiva'] = { slab_foundation: { initial_indoor_air_temperature: 20, footing_wall_construction_name: 'kiva_wall_c', wall_height_above_grade: 0, wall_depth_below_slab: 0 } }
  e['SurfaceProperty:ExposedFoundationPerimeter'] = { [`${floorName}_perimeter`]: { surface_name: floorName, exposed_perimeter_calculation_method: 'TotalExposedPerimeter', total_exposed_perimeter: P } }
  return e
}

const VARIANTS: [string, Variant][] = [
  ['base_ff40_deep40', {}],
  ['far_field_100', { far_field_m: 100 }],
  ['deep_100', { deep_m: 100 }],
  ['ff100_deep100', { far_field_m: 100, deep_m: 100 }],
  ['three_years_last', { years: 3 }],
  ['insulation_below_concrete', { insulation_below: true }],
]

async function probe(name: string, o: Omit<GroundBoxOptions, 'ground'>, variants: [string, Variant][]) {
  const iso = groundBox({ ...o, ground: ISO })
  const r = runModel(iso.doc, W, iso.lib, QUARTER_HOUR_OPTIONS)
  const g = r.ground!, f = g.floors[0]
  const hand = Array.from({ length: 12 }, (_, m) => monthlyHeatFlow(f.h_g_w_per_k, f.h_pe_w_per_k, f.beta_months!, 20, ext, m + 1) * ext.hours[m] / 1000)
  const handSum = hand.reduce((s, x) => s + x, 0)
  const input = toEnergyPlus(iso.doc, W, iso.lib, r)
  const floorName = Object.keys(input.epjson['BuildingSurface:Detailed']).find((k) => (input.epjson['BuildingSurface:Detailed'][k] as any).outside_boundary_condition === 'OtherSideCoefficients')!
  const out: any[] = []
  for (const [vn, v] of variants) {
    const k = await kivaRun(`${name}_${vn}`, kiva(input.epjson, floorName, g.exposed_perimeter_m, (iso.lib.floor.layers ?? []).length, o, v), input.schedules_csv, floorName, v.years ?? 1)
    const sum = k.monthly.reduce((s, x) => s + x, 0)
    const row = { variant: vn, ...v, rows: k.rows, by_year_kwh: k.by_year, kiva_kwh: Math.round(sum), hand_vs_kiva_pct: +((handSum / sum - 1) * 100).toFixed(1), u_eff_kiva: +(sum * 1000 / (8760 * f.area_m2 * (20 - ext.mean_c))).toFixed(4), monthly_kwh: k.monthly.map(Math.round) }
    console.log(JSON.stringify({ case: name, ...row, monthly_kwh: undefined }))
    out.push(row)
  }
  return { case: name, ...o, u_iso: f.u_iso_w_per_m2k, u_layers: f.u_layers_w_per_m2k, b_prime_m: g.b_prime_m, hand_kwh: Math.round(handSum), variants: out }
}

const LONG: [string, Variant] = ['twelve_years', { years: 12 }]
const which = process.env.PROBE ?? 'variants'
const cases = which === 'long' ? [
  await probe('L1_large_insulated', { W: 60, D: 40, insulation_m: 0.1, walls: 'near_adiabatic' }, [LONG]),
  await probe('L0_large_uninsulated', { W: 60, D: 40, insulation_m: 0, walls: 'near_adiabatic' }, [LONG]),
  await probe('S0_small_uninsulated', { W: 20, D: 10, insulation_m: 0, walls: 'near_adiabatic' }, [LONG]),
  await probe('S1_small_insulated', { W: 20, D: 10, insulation_m: 0.1, walls: 'near_adiabatic' }, [LONG]),
] : [
  await probe('L1_large_insulated', { W: 60, D: 40, insulation_m: 0.1, walls: 'near_adiabatic' }, VARIANTS),
  await probe('L0_large_uninsulated', { W: 60, D: 40, insulation_m: 0, walls: 'near_adiabatic' }, [VARIANTS[0], VARIANTS[3], VARIANTS[4]]),
  await probe('S0_small_uninsulated', { W: 20, D: 10, insulation_m: 0, walls: 'near_adiabatic' }, [VARIANTS[0], VARIANTS[3], VARIANTS[4]]),
  await probe('S1_small_insulated', { W: 20, D: 10, insulation_m: 0.1, walls: 'near_adiabatic' }, [VARIANTS[0], VARIANTS[3], VARIANTS[4]]),
]
writeFileSync(outPath, JSON.stringify({ source: 'scripts/133_kiva_probe.mts', weather: { file: path.basename(epwPath), sha256: W.sha256, mean_c: ext.mean_c }, cases }, null, 1))
