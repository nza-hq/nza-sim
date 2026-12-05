/**
 * Brief 133: the ground referee. Each case is the ground box (frontend/src/thermal/engine/__tests__/groundBox.ts), one
 * room held at 20 °C, run four ways on one weather file:
 *   nza_iso    NZA Sim's run (the app's quarter-hour options) with building.site.ground 'iso13370' (clay or silt)
 *   nza_today  the same with 'annual_mean_outdoor' (today's method)
 *   ep_iso     EnergyPlus with the translator's ISO 13370 floor (equivalent construction, monthly virtual temperature)
 *   ep_kiva    EnergyPlus with Foundation:Kiva: its own 2-D ground heat transfer under the same slab layers, the same
 *              soil (λ 1.5, ρc 3.0 MJ/m³K), exposed perimeter and weather; the floor surface's outside boundary is
 *              'Foundation'. Everything else in the EnergyPlus file is the translator's, unchanged.
 * Floor heat loss is read as the floor's inside face conduction (EnergyPlus) or the floor element's boundary heat over
 * the year (NZA Sim; storage over a year is negligible). The ISO 13370 hand value is Σ Φ_m t_m at θ_i 20 °C.
 *
 * Run from frontend/:  npx vite-node ../scripts/133_ground_referee.mts <weather.epw> <out.json> [<runs dir>]
 * Needs EnergyPlus (ENERGYPLUS_DIR). Gates are in docs/briefs/active/133_ground-iso13370.md (written before results).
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
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-133')
const epwText = readFileSync(epwPath, 'utf8')
const W = await parseEpw(new Uint8Array(readFileSync(epwPath)))
const ext = outdoorCycle(W)
const ISO = { method: 'iso13370', floor_type: 'slab_on_ground', soil: 'clay_silt', wall_thickness_m: 0.3 }
const SOIL = { lambda: 1.5, density: 1500, cp: 2000 }  // ρc 3.0 MJ/m³K, ISO 13370 Table 7 clay or silt
const FLOOR_VAR = 'Surface Inside Face Conduction Heat Transfer Energy'
const monthOf = (row: Record<string, number[]>) => Number(Object.keys(row)[0].slice(0, 2))

async function ep(label: string, epjson: any, schedules_csv: string, floorName: string) {
  epjson['Output:Variable'] ??= {}
  epjson['Output:Variable']['Output:Variable floor'] = { key_value: floorName, variable_name: FLOOR_VAR, reporting_frequency: 'Hourly' }
  const out = await runEnergyPlus({ epjson, schedules_csv, epw: epwText }, path.join(runs, label))
  const j = JSON.parse(readFileSync(path.join(runs, label, 'eplusout_hourly.json'), 'utf8'))
  const col = j.Cols.findIndex((c: any) => c.Variable.toUpperCase() === `${floorName.toUpperCase()}:${FLOOR_VAR.toUpperCase()}`)
  if (col < 0) throw new Error(`${label}: no floor column`)
  // Into the zone is positive in EnergyPlus; loss = minus that.
  const monthly = new Array(12).fill(0)
  for (const r of j.Rows) monthly[monthOf(r) - 1] += -(Object.values(r)[0] as number[])[col] / 3.6e6
  const z = Object.values(out.zones)[0] as any
  const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)
  return { floor_loss_kwh: sum(monthly), floor_monthly_kwh: monthly, heating_kwh: sum(z.heating_wh) / 1000, warnings: out.warnings, severe: out.severe, severe_text: out.severe_text }
}

function kiva(epjson: any, floorName: string, P: number, floorLayers: any[], dims: { W: number; D: number }, deep: 'default' | 'zero_flux_40m' | 'iso_boundary') {
  const e = structuredClone(epjson)
  const s = e['BuildingSurface:Detailed'][floorName]
  // The translator's floor is a square of the floor's area; Kiva reads the footprint, so it is made W × D (same area,
  // same corner, same directions), or Kiva caps the exposed perimeter at the square's.
  const v = s.vertices.map((p: any) => [p.vertex_x_coordinate, p.vertex_y_coordinate, p.vertex_z_coordinate])
  const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]), len = (a: number[]) => Math.hypot(...a)
  const e1 = sub(v[1], v[0]), e3 = sub(v[3], v[0])
  const u1 = e1.map((x) => x / len(e1)), u3 = e3.map((x) => x / len(e3))
  const corner = (a: number, b: number) => v[0].map((x: number, i: number) => x + a * u1[i] + b * u3[i])
  const pts = [corner(0, 0), corner(dims.W, 0), corner(dims.W, dims.D), corner(0, dims.D)]
  s.vertices = pts.map((p) => ({ vertex_x_coordinate: p[0], vertex_y_coordinate: p[1], vertex_z_coordinate: p[2] }))
  // The slab's own layers only (the soil is Kiva's), the same materials the translator wrote for them.
  const cons = e.Construction[s.construction_name]
  const names = [cons.outside_layer, ...Object.keys(cons).filter((k) => k.startsWith('layer_')).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6))).map((k) => cons[k])]
  const own = names.slice(names.length - floorLayers.length)
  e.Construction.kiva_floor = Object.fromEntries(own.map((n: string, i: number) => [i === 0 ? 'outside_layer' : `layer_${i + 1}`, n]))
  s.construction_name = 'kiva_floor'
  s.outside_boundary_condition = 'Foundation'
  s.outside_boundary_condition_object = 'slab_foundation'
  delete e['SurfaceProperty:OtherSideCoefficients']
  // The wall below the room: ISO 13370 counts its thickness w in d_t as if it were ground (no material of its own; the
  // wall/floor junction's own Ψ is thermal bridging's), so in Kiva it is 0.3 m of the same soil, and the slab is at
  // grade. (First run: 0.3 m of insulation, which is vertical edge insulation the ISO case does not have; recorded.)
  e.Material.kiva_wall = { roughness: 'MediumRough', thickness: 0.3, conductivity: SOIL.lambda, density: SOIL.density, specific_heat: SOIL.cp }
  e.Construction.kiva_wall_c = { outside_layer: 'kiva_wall' }
  e['Foundation:Kiva:Settings'] = { 'Foundation:Kiva:Settings 1': { soil_conductivity: SOIL.lambda, soil_density: SOIL.density, soil_specific_heat: SOIL.cp, ...(deep !== 'default' ? { deep_ground_boundary_condition: 'ZeroFlux', deep_ground_depth: 40 } : {}), ...(deep === 'iso_boundary' ? { ground_solar_absorptivity: 0, ground_thermal_absorptivity: 0 } : {}) } }
  e['Foundation:Kiva'] = { slab_foundation: { initial_indoor_air_temperature: 20, footing_wall_construction_name: 'kiva_wall_c', wall_height_above_grade: 0, wall_depth_below_slab: 0 } }
  e['SurfaceProperty:ExposedFoundationPerimeter'] = { [`${floorName}_perimeter`]: { surface_name: floorName, exposed_perimeter_calculation_method: 'TotalExposedPerimeter', total_exposed_perimeter: P } }
  return e
}

async function runCase(name: string, o: Omit<GroundBoxOptions, 'ground'>) {
  const iso = groundBox({ ...o, ground: ISO })
  const today = groundBox({ ...o, ground: { method: 'annual_mean_outdoor' } })
  const rIso = runModel(iso.doc, W, iso.lib, QUARTER_HOUR_OPTIONS)
  const rToday = runModel(today.doc, W, today.lib, QUARTER_HOUR_OPTIONS)
  const slab = (r: typeof rIso) => -r.zones[0].breakdown.find((l) => l.term === 'conduction' && l.surface_id === 'slab')!.kwh
  const g = rIso.ground!, f = g.floors[0]
  const hand = Array.from({ length: 12 }, (_, m) => monthlyHeatFlow(f.h_g_w_per_k, f.h_pe_w_per_k, f.beta_months!, 20, ext, m + 1) * ext.hours[m] / 1000)
  const input = toEnergyPlus(iso.doc, W, iso.lib, rIso)
  const floorName = Object.keys(input.epjson['BuildingSurface:Detailed']).find((k) => (input.epjson['BuildingSurface:Detailed'][k] as any).outside_boundary_condition === 'OtherSideCoefficients')!
  const epIso = await ep(`${name}_ep_iso`, structuredClone(input.epjson), input.schedules_csv, floorName)
  // Kiva twice: its own default deep ground (Autoselect: in London it finds a water table and holds the ground at 1.1 m
  // at a constant temperature), and the semi-infinite dry ground ISO 13370 assumes (ZeroFlux at 40 m; ground water is
  // ISO 13370 6.6.4's separate correction, not built).
  const epKiva = await ep(`${name}_ep_kiva`, kiva(input.epjson, floorName, g.exposed_perimeter_m, (iso.lib.floor.layers ?? []), o, 'zero_flux_40m'), input.schedules_csv, floorName)
  // Diagnostic (no gate): Kiva with ISO 13370's own boundary, the grade at the air's temperature (no sun or long-wave on it).
  const epKivaIsoBc = await ep(`${name}_ep_kiva_isobc`, kiva(input.epjson, floorName, g.exposed_perimeter_m, (iso.lib.floor.layers ?? []), o, 'iso_boundary'), input.schedules_csv, floorName)
  const epKivaDefault = await ep(`${name}_ep_kiva_default`, kiva(input.epjson, floorName, g.exposed_perimeter_m, (iso.lib.floor.layers ?? []), o, 'default'), input.schedules_csv, floorName)
  const todayIn = toEnergyPlus(today.doc, W, today.lib, rToday)
  const epToday = await ep(`${name}_ep_today`, structuredClone(todayIn.epjson), todayIn.schedules_csv, floorName)
  const pct = (a: number, b: number) => +((a / b - 1) * 100).toFixed(1)
  const peak = (a: number[]) => a.indexOf(Math.max(...a)) + 1
  const row = {
    case: name, ...o, iso: { label: g.label, b_prime_m: +g.b_prime_m.toFixed(3), u_layers: +f.u_layers_w_per_m2k.toFixed(4), u_iso: +f.u_iso_w_per_m2k.toFixed(4), h_pe: +f.h_pe_w_per_k.toFixed(2), beta_months: +f.beta_months!.toFixed(3), theta_virtual_c: f.theta_virtual_c.map((x) => +x.toFixed(2)) },
    floor_loss_kwh: {
      iso_hand: Math.round(hand.reduce((s, x) => s + x, 0)), nza_iso: Math.round(slab(rIso)), nza_today: Math.round(slab(rToday)),
      ep_iso: Math.round(epIso.floor_loss_kwh), ep_kiva: Math.round(epKiva.floor_loss_kwh), ep_kiva_default_deep_ground: Math.round(epKivaDefault.floor_loss_kwh), ep_kiva_iso_boundary: Math.round(epKivaIsoBc.floor_loss_kwh), ep_today: Math.round(epToday.floor_loss_kwh),
    },
    gate1_nza_iso_vs_kiva_pct: pct(slab(rIso), epKiva.floor_loss_kwh),
    ep_iso_vs_kiva_pct: pct(epIso.floor_loss_kwh, epKiva.floor_loss_kwh),
    today_vs_kiva_pct: pct(slab(rToday), epKiva.floor_loss_kwh),
    nza_iso_vs_kiva_default_deep_ground_pct: pct(slab(rIso), epKivaDefault.floor_loss_kwh),
    nza_iso_vs_kiva_iso_boundary_pct: pct(slab(rIso), epKivaIsoBc.floor_loss_kwh),
    hand_vs_kiva_iso_boundary_pct: pct(hand.reduce((s, x) => s + x, 0), epKivaIsoBc.floor_loss_kwh),
    a3_ep_iso_vs_nza_iso_pct: pct(epIso.floor_loss_kwh, slab(rIso)),
    a2_nza_iso_vs_hand_pct: pct(slab(rIso), hand.reduce((s, x) => s + x, 0)),
    peak_month: { iso_hand: peak(hand), ep_iso: peak(epIso.floor_monthly_kwh), ep_kiva: peak(epKiva.floor_monthly_kwh), ep_kiva_default_deep_ground: peak(epKivaDefault.floor_monthly_kwh), ep_kiva_iso_boundary: peak(epKivaIsoBc.floor_monthly_kwh) },
    monthly_kwh: { iso_hand: hand.map(Math.round), ep_iso: epIso.floor_monthly_kwh.map(Math.round), ep_kiva: epKiva.floor_monthly_kwh.map(Math.round), ep_kiva_default_deep_ground: epKivaDefault.floor_monthly_kwh.map(Math.round), ep_kiva_iso_boundary: epKivaIsoBc.floor_monthly_kwh.map(Math.round), ep_today: epToday.floor_monthly_kwh.map(Math.round) },
    heating_kwh: { nza_iso: Math.round(rIso.zones[0].annual.heating_kwh), nza_today: Math.round(rToday.zones[0].annual.heating_kwh), ep_iso: Math.round(epIso.heating_kwh), ep_kiva: Math.round(epKiva.heating_kwh), ep_kiva_default_deep_ground: Math.round(epKivaDefault.heating_kwh), ep_today: Math.round(epToday.heating_kwh) },
    ep: { warnings: [epIso.warnings, epKiva.warnings, epToday.warnings], severe: [epIso.severe, epKiva.severe, epToday.severe] },
  }
  console.log(JSON.stringify({ case: name, floor: row.floor_loss_kwh, heating: row.heating_kwh, gate1: row.gate1_nza_iso_vs_kiva_pct, peak: row.peak_month }))
  return row
}

const cases = [
  await runCase('S0_small_uninsulated', { W: 20, D: 10, insulation_m: 0, walls: 'near_adiabatic' }),
  await runCase('S1_small_insulated', { W: 20, D: 10, insulation_m: 0.1, walls: 'near_adiabatic' }),
  await runCase('L1_large_insulated', { W: 60, D: 40, insulation_m: 0.1, walls: 'near_adiabatic' }),
  await runCase('Z0_small_uninsulated_ordinary_walls', { W: 20, D: 10, insulation_m: 0, walls: 'ordinary' }),
]
writeFileSync(outPath, JSON.stringify({ source: 'scripts/133_ground_referee.mts', weather: { file: path.basename(epwPath), sha256: W.sha256, mean_c: ext.mean_c, amplitude_k: ext.amplitude_k, coldest_month: ext.coldest_month }, cases }, null, 1))
