/**
 * Brief 131 referee (b): solar PV against EnergyPlus 25.2 on the same weather, with EnergyPlus's own objects.
 *
 *   PVWatts   three Generator:PVWatts arrays (TiltAzimuth, unshaded), each on its own load centre with an
 *             ElectricLoadCenter:Inverter:PVWatts, so each array's AC is its own. Compared: annual, monthly and hourly AC.
 *   POA       the same three planes as Shading:Site:Detailed surfaces, far apart, each carrying a Generator:Photovoltaic
 *             with PhotovoltaicPerformance:Simple (fixed efficiency), and "Surface Outside Face Incident Solar Radiation
 *             Rate per Area": EnergyPlus's own plane-of-array irradiance (Perez, its own sun) against solar.ts.
 *   1 time step an hour (no weather interpolation); shading updated every time step (no 20-day sun-position averaging).
 *
 * Gates (docs/briefs/active/131_carbon-cost-peak-pv.md, set before any result was seen): per array, annual AC within 3 %;
 * months with ≥ 3 % of EnergyPlus's year within 5 %; hourly mean bias within 2 % and CV(RMSE) within 15 % over hours either
 * produces; annual POA within 2 % per plane.
 *
 * Run from frontend/:  npx vite-node ../scripts/131_pv_referee.mts <weather.epw> <out.json> [<run dir>]
 * Needs EnergyPlus (ENERGYPLUS_DIR).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { parseEpw } from '../frontend/src/thermal/engine/epw'
import { runPv } from '../frontend/src/thermal/engine/pv'
import { RUN_OPTIONS } from '../frontend/src/sim2/run/seam'
import type { PvArray } from '../frontend/src/thermal/schema/energy'

const [epwPath, outPath, dirArg] = process.argv.slice(2)
const dir = dirArg ?? path.join(os.tmpdir(), 'nza-131')
mkdirSync(dir, { recursive: true })
const EP = process.env.ENERGYPLUS_DIR
if (!EP) throw new Error('set ENERGYPLUS_DIR')

const ARRAYS: PvArray[] = [
  { id: 'S1', tilt_deg: 35, azimuth_deg: 180, dc_kwp: 10, module_type: 'standard', mounting: 'open_rack', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1 },
  { id: 'E1', tilt_deg: 15, azimuth_deg: 90, dc_kwp: 5, module_type: 'premium', mounting: 'roof_mount', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.2 },
  { id: 'W1', tilt_deg: 90, azimuth_deg: 270, dc_kwp: 3, module_type: 'thin_film', mounting: 'roof_mount', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1 },
]
const EP_MODULE = { standard: 'Standard', premium: 'Premium', thin_film: 'ThinFilm' } as const
const EP_MOUNT = { open_rack: 'FixedOpenRack', roof_mount: 'FixedRoofMounted' } as const

const epw = readFileSync(epwPath)
const weather = await parseEpw(new Uint8Array(epw))
const hd = weather.header

/** A 2 m × 2 m plane at tilt β facing azimuth γ (from north, clockwise), centred at (x, 0, 3): vertices counter-clockwise seen from its front. */
function plane(cx: number, tilt: number, az: number) {
  const D = Math.PI / 180, b = tilt * D, g = az * D
  const n = [Math.sin(b) * Math.sin(g), Math.sin(b) * Math.cos(g), Math.cos(b)]          // outward normal (x east, y north)
  const u = [Math.cos(g), -Math.sin(g), 0]                                                 // horizontal, along the plane
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]] // up the slope (n × u)
  const p = (a: number, c: number) => ({ vertex_x_coordinate: cx + a * u[0] + c * v[0], vertex_y_coordinate: a * u[1] + c * v[1], vertex_z_coordinate: 3 + a * u[2] + c * v[2] })
  return [p(-1, 1), p(-1, -1), p(1, -1), p(1, 1)]
}

const model: Record<string, Record<string, unknown>> = {
  Version: { Version: { version_identifier: '25.2' } },
  Building: { PV: { north_axis: 0, terrain: 'City', solar_distribution: 'MinimalShadowing', maximum_number_of_warmup_days: 25, minimum_number_of_warmup_days: 1 } },
  Timestep: { Timestep: { number_of_timesteps_per_hour: 1 } },
  SimulationControl: { SimulationControl: { do_zone_sizing_calculation: 'No', do_system_sizing_calculation: 'No', do_plant_sizing_calculation: 'No', run_simulation_for_sizing_periods: 'No', run_simulation_for_weather_file_run_periods: 'Yes' } },
  RunPeriod: { Year: { begin_month: 1, begin_day_of_month: 1, end_month: 12, end_day_of_month: 31, day_of_week_for_start_day: 'Sunday', use_weather_file_holidays_and_special_days: 'No', use_weather_file_daylight_saving_period: 'No', apply_weekend_holiday_rule: 'No', use_weather_file_rain_indicators: 'Yes', use_weather_file_snow_indicators: 'Yes' } },
  'Site:Location': { Site: { latitude: hd.latitude, longitude: hd.longitude, time_zone: hd.time_zone, elevation: hd.elevation } },
  GlobalGeometryRules: { GlobalGeometryRules: { starting_vertex_position: 'UpperLeftCorner', vertex_entry_direction: 'Counterclockwise', coordinate_system: 'World' } },
  ShadowCalculation: { ShadowCalculation: { shading_calculation_method: 'PolygonClipping', shading_calculation_update_frequency_method: 'Timestep', sky_diffuse_modeling_algorithm: 'SimpleSkyDiffuseModeling' } },
  'Shading:Site:Detailed': {}, 'Generator:Photovoltaic': {}, 'PhotovoltaicPerformance:Simple': { Simple20: { fraction_of_surface_area_with_active_solar_cells: 1, conversion_efficiency_input_mode: 'Fixed', value_for_cell_efficiency_if_fixed: 0.2 } },
  'Generator:PVWatts': {}, 'ElectricLoadCenter:Inverter:PVWatts': {}, 'ElectricLoadCenter:Generators': {}, 'ElectricLoadCenter:Distribution': {}, 'ElectricLoadCenter:Inverter:Simple': { InvPOA: { inverter_efficiency: 1 } },
  'Output:Variable': {}, 'Output:VariableDictionary': { VariableDictionary: { key_field: 'IDF' } },
}
const POA_GENS: unknown[] = []
ARRAYS.forEach((a, i) => {
  model['Shading:Site:Detailed'][`Plane_${a.id}`] = { vertices: plane(200 * (i + 1), a.tilt_deg, a.azimuth_deg) }
  model['Generator:Photovoltaic'][`PVPOA_${a.id}`] = { surface_name: `Plane_${a.id}`, photovoltaic_performance_object_type: 'PhotovoltaicPerformance:Simple', module_performance_name: 'Simple20', heat_transfer_integration_mode: 'Decoupled', number_of_series_strings_in_parallel: 1, number_of_modules_in_series: 1 }
  POA_GENS.push({ generator_name: `PVPOA_${a.id}`, generator_object_type: 'Generator:Photovoltaic', generator_rated_electric_power_output: 1000 })
  model['Generator:PVWatts'][`PVW_${a.id}`] = { pvwatts_version: '5', dc_system_capacity: a.dc_kwp! * 1000, module_type: EP_MODULE[a.module_type], array_type: EP_MOUNT[a.mounting], system_losses: a.system_losses_pct / 100, array_geometry_type: 'TiltAzimuth', tilt_angle: a.tilt_deg, azimuth_angle: a.azimuth_deg, ground_coverage_ratio: 0.4 }
  model['ElectricLoadCenter:Inverter:PVWatts'][`Inv_${a.id}`] = { dc_to_ac_size_ratio: a.dc_ac_ratio, inverter_efficiency: a.inverter_efficiency_pct / 100 }
  model['ElectricLoadCenter:Generators'][`Gens_${a.id}`] = { generator_outputs: [{ generator_name: `PVW_${a.id}`, generator_object_type: 'Generator:PVWatts', generator_rated_electric_power_output: a.dc_kwp! * 1000 }] }
  model['ElectricLoadCenter:Distribution'][`ELC_${a.id}`] = { generator_list_name: `Gens_${a.id}`, generator_operation_scheme_type: 'Baseload', electrical_buss_type: 'DirectCurrentWithInverter', inverter_name: `Inv_${a.id}` }
})
model['ElectricLoadCenter:Generators'].Gens_POA = { generator_outputs: POA_GENS }
model['ElectricLoadCenter:Distribution'].ELC_POA = { generator_list_name: 'Gens_POA', generator_operation_scheme_type: 'Baseload', electrical_buss_type: 'DirectCurrentWithInverter', inverter_name: 'InvPOA' }
const vars = ['Surface Outside Face Incident Solar Radiation Rate per Area', 'Generator Produced DC Electricity Energy', 'Inverter AC Output Electricity Energy', 'Generator PV Cell Temperature', 'Plane of Array Irradiance', 'Site Direct Solar Radiation Rate per Area', 'Site Diffuse Solar Radiation Rate per Area']
vars.forEach((v, i) => { model['Output:Variable'][`V${i}`] = { key_value: '*', variable_name: v, reporting_frequency: 'Hourly' } })

writeFileSync(path.join(dir, 'in.epJSON'), JSON.stringify(model, null, 1))
writeFileSync(path.join(dir, 'weather.epw'), epw)
const run = spawnSync(path.join(EP, 'energyplus'), ['-w', 'weather.epw', '-d', '.', '-r', 'in.epJSON'], { cwd: dir, encoding: 'utf8' })
const err = readFileSync(path.join(dir, 'eplusout.err'), 'utf8')
if (run.status !== 0 || /\*\* Severe/.test(err)) { console.error(err); throw new Error(`EnergyPlus failed (${run.status})`) }

// Read the hourly CSV.
const csv = readFileSync(path.join(dir, 'eplusout.csv'), 'utf8').trim().split(/\r?\n/)
const head = csv[0].split(',')
const rows = csv.slice(1).map((l) => l.split(','))
if (rows.length !== weather.hours.count) throw new Error(`EnergyPlus gave ${rows.length} hours`)
const col = (re: RegExp) => { const i = head.findIndex((h) => re.test(h)); if (i < 0) throw new Error(`no column ${re}; have ${head.join(' | ')}`); return rows.map((r) => Number(r[i])) }

const ours = runPv(ARRAYS, weather, RUN_OPTIONS.solar)
if (!ours.ok) throw new Error(JSON.stringify(ours.missing))
const sum = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s }
const pct = (a: number, b: number) => +((a / b - 1) * 100).toFixed(2)
const out: Record<string, unknown>[] = []
let allPass = true
ARRAYS.forEach((a, i) => {
  const o = ours.pv.arrays[i]
  const epAc = col(new RegExp(`^INV_${a.id}:Inverter AC Output Electricity Energy`, 'i')).map((j) => j / 3600)   // J in the hour → W
  const epDc = col(new RegExp(`^PVW_${a.id}:Generator Produced DC Electricity Energy`, 'i')).map((j) => j / 3600)
  const epPoa = col(new RegExp(`^PLANE_${a.id}:Surface Outside Face Incident Solar Radiation Rate per Area`, 'i'))
  let epPoaPvw: number[] | null = null, epTc: number[] | null = null
  try { epPoaPvw = col(new RegExp(`^PVW_${a.id}:Plane of Array Irradiance`, 'i')) } catch { /* not reported */ }
  try { epTc = col(new RegExp(`^PVW_${a.id}:Generator PV Cell Temperature`, 'i')) } catch { /* not reported */ }
  const annual = { nza_kwh: +(o.ac_kwh).toFixed(1), ep_kwh: +(sum(epAc) / 1000).toFixed(1), diff_pct: pct(o.ac_kwh, sum(epAc) / 1000) }
  const epMonthly = new Array(12).fill(0)
  for (let h = 0; h < epAc.length; h++) epMonthly[weather.hours.month[h] - 1] += epAc[h] / 1000
  const months = epMonthly.map((ep, m) => ({ month: m + 1, nza_kwh: +o.monthly_ac_kwh[m].toFixed(1), ep_kwh: +ep.toFixed(1), diff_pct: pct(o.monthly_ac_kwh[m], ep), gated: ep >= 0.03 * sum(epMonthly) }))
  // Hourly over hours either produces.
  let n = 0, bias = 0, sq = 0, epSum = 0
  for (let h = 0; h < epAc.length; h++) {
    if (!(epAc[h] > 0 || o.ac_w[h] > 0)) continue
    n++; bias += o.ac_w[h] - epAc[h]; sq += (o.ac_w[h] - epAc[h]) ** 2; epSum += epAc[h]
  }
  const mean = epSum / n
  const hourly = { hours: n, mean_bias_pct: +((bias / n / mean) * 100).toFixed(2), cv_rmse_pct: +((Math.sqrt(sq / n) / mean) * 100).toFixed(2) }
  const poa = { nza_kwh_m2: +o.poa_kwh_m2.toFixed(1), ep_surface_kwh_m2: +(sum(epPoa) / 1000).toFixed(1), diff_pct: pct(o.poa_kwh_m2, sum(epPoa) / 1000), ep_pvwatts_kwh_m2: epPoaPvw ? +(sum(epPoaPvw) / 1000).toFixed(1) : null, diff_vs_pvwatts_pct: epPoaPvw ? pct(o.poa_kwh_m2, sum(epPoaPvw) / 1000) : null }
  const dc = { nza_kwh: +o.dc_kwh.toFixed(1), ep_kwh: +(sum(epDc) / 1000).toFixed(1), diff_pct: pct(o.dc_kwh, sum(epDc) / 1000) }
  // Irradiance-weighted mean cell temperature, ours and EnergyPlus's.
  const wT = (p: ArrayLike<number>, t: ArrayLike<number>) => { let a2 = 0, b2 = 0; for (let h = 0; h < p.length; h++) if (p[h] > 0) { a2 += p[h] * t[h]; b2 += p[h] } return +(a2 / b2).toFixed(2) }
  const tcell = epTc && epPoaPvw ? { nza_c: wT(o.poa_w_m2, o.tcell_c), ep_c: wT(epPoaPvw, epTc) } : null
  const gates = {
    annual: Math.abs(annual.diff_pct) <= 3,
    monthly: months.filter((m) => m.gated).every((m) => Math.abs(m.diff_pct) <= 5),
    hourly_bias: Math.abs(hourly.mean_bias_pct) <= 2,
    hourly_cv: hourly.cv_rmse_pct <= 15,
    poa: Math.abs(poa.diff_pct) <= 2,
  }
  allPass &&= Object.values(gates).every(Boolean)
  const row = { array: a, annual, dc, poa, tcell, hourly, months, gates }
  console.log(JSON.stringify({ id: a.id, annual, dc, poa, tcell, hourly, gates }))
  out.push(row)
})
const ver = /EnergyPlus, Version ([^,]+)/.exec(err)?.[1] ?? null
writeFileSync(outPath, JSON.stringify({ energyplus: ver, weather: { file: path.basename(epwPath), sha256: weather.sha256, station: `${hd.city} (${hd.source})` }, solar_options: RUN_OPTIONS.solar, all_pass: allPass, arrays: out, warnings: (err.match(/\*\* Warning \*\*.*/g) ?? []).slice(0, 20) }, null, 1))
console.log(allPass ? 'ALL GATES PASS' : 'SOME GATES FAIL')
