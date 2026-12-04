/**
 * Brief 135 (b): the moisture balance against EnergyPlus 25.2, gates fixed in the brief before any result was seen.
 *
 * One zone, a 10 × 5 × 3 m box (no windows, floor adiabatic), with People (4 at 130 W, sensible heat fraction 75/130,
 * so 55 W latent each, on an office schedule), ZoneInfiltration 0.5 ach (Density Basis Outdoor, its default),
 * ZoneVentilation 0.02 m³/s on the office schedule, ZoneHVAC:IdealLoadsAirSystem at 20/24 °C always, and
 * ZoneAirHeatBalanceAlgorithm AnalyticalSolution at 4 steps an hour. Cases:
 *   F  no humidity control (free moisture)
 *   D  Humidistat dehumidification at 60 % RH
 *   S  ConstantSensibleHeatRatio 0.7, Minimum Cooling Supply Air Humidity Ratio 0.0001
 *   H  Humidistat humidification at 30 % RH
 *
 * NZA's moisture.ts runs the same inputs, driven by EnergyPlus's own hourly zone air temperature, its reported
 * infiltration and ventilation mass flows and (case S) its sensible cooling, so the moisture physics is compared alone.
 *
 * Run from frontend/:  npx vite-node ../scripts/135_moisture_referee.mts <energyplus dir> <out.json> [--coil] <label=epw> ...
 * --coil: NZA states the cooling coil's supply air at 13 °C, EnergyPlus's ideal loads minimum supply temperature.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseEpw } from '../frontend/src/thermal/engine/epw'
import { rhoAir } from '../frontend/src/thermal/engine/airflow'
import { runMoisture, wAtRh, type Dehumidify } from '../frontend/src/thermal/engine/moisture'

const [epDir, outPath, ...rest] = process.argv.slice(2)
// --coil: NZA states the cooling coil's supply air at EnergyPlus's ideal loads minimum supply temperature, 13 °C.
const COIL = rest.includes('--coil')
const weathers = rest.filter((x) => !x.startsWith('--'))
// EnergyPlus's run folders (with a copy of each EPW: never commit them) go outside the repo.
const runs = process.env.NZA_135_RUNS ?? path.join(os.tmpdir(), 'nza-135')

const OFFICE = Array.from({ length: 24 }, (_, h) => (h >= 8 && h < 18 ? 1 : 0))
const PEOPLE = 4, ACT = 130, LATENT = 55, ACH = 0.5, VENT = 0.02, VOL = 10 * 5 * 3

function epjson(c: 'F' | 'D' | 'S' | 'H') {
  const v = (x: [number, number, number][]) => x.map(([a, b, z]) => ({ vertex_x_coordinate: a, vertex_y_coordinate: b, vertex_z_coordinate: z }))
  const surf = (type: string, cons: string, verts: [number, number, number][], bc = 'Outdoors') => ({
    surface_type: type, construction_name: cons, zone_name: 'Room', outside_boundary_condition: bc,
    sun_exposure: bc === 'Outdoors' ? 'SunExposed' : 'NoSun', wind_exposure: bc === 'Outdoors' ? 'WindExposed' : 'NoWind', vertices: v(verts),
  })
  const W = 10, D = 5, Z = 3
  const hourly = (name: string) => ({ key_value: '*', variable_name: name, reporting_frequency: 'Hourly' })
  const compact = (vals: number[]) => {
    const data: any[] = [{ field: 'Through: 12/31' }, { field: 'For: Weekdays SummerDesignDay WinterDesignDay' }]
    for (let h = 0; h < 24; h++) data.push({ field: `Until: ${String(h + 1).padStart(2, '0')}:00` }, { field: vals[h] })
    data.push({ field: 'For: AllOtherDays' }, { field: 'Until: 24:00' }, { field: 0 })
    return { schedule_type_limits_name: 'Any', data }
  }
  const constant = (x: number) => ({ schedule_type_limits_name: 'Any', hourly_value: x })
  const il: any = {
    zone_supply_air_node_name: 'Room supply', zone_exhaust_air_node_name: 'Room exhaust', heating_limit: 'NoLimit', cooling_limit: 'NoLimit',
    dehumidification_control_type: c === 'D' ? 'Humidistat' : c === 'S' ? 'ConstantSensibleHeatRatio' : 'None',
    cooling_sensible_heat_ratio: 0.7, humidification_control_type: c === 'H' ? 'Humidistat' : 'None',
    ...(c === 'S' ? { minimum_cooling_supply_air_humidity_ratio: 0.0001 } : {}),
  }
  return {
    Version: { 'Version 1': { version_identifier: '25.2' } },
    SimulationControl: { 'SimulationControl 1': { do_zone_sizing_calculation: 'No', do_system_sizing_calculation: 'No', do_plant_sizing_calculation: 'No', run_simulation_for_sizing_periods: 'No', run_simulation_for_weather_file_run_periods: 'Yes' } },
    Building: { Box: { terrain: 'Suburbs', solar_distribution: 'FullExterior', maximum_number_of_warmup_days: 25, minimum_number_of_warmup_days: 6 } },
    Timestep: { 'Timestep 1': { number_of_timesteps_per_hour: 4 } },
    ZoneAirHeatBalanceAlgorithm: { 'ZoneAirHeatBalanceAlgorithm 1': { algorithm: 'AnalyticalSolution' } },
    RunPeriod: { Year: { begin_month: 1, begin_day_of_month: 1, end_month: 12, end_day_of_month: 31, day_of_week_for_start_day: 'Monday', use_weather_file_holidays_and_special_days: 'No', use_weather_file_daylight_saving_period: 'No' } },
    GlobalGeometryRules: { 'GlobalGeometryRules 1': { starting_vertex_position: 'UpperLeftCorner', vertex_entry_direction: 'Counterclockwise', coordinate_system: 'Relative' } },
    ScheduleTypeLimits: { Any: {} },
    'Schedule:Constant': { On: constant(1), Activity: constant(ACT), Heat: constant(20), Cool: constant(24), Humid: constant(c === 'H' ? 30 : 0), Dehumid: constant(60), Control: constant(4) },
    'Schedule:Compact': { Office: compact(OFFICE) },
    Material: { Insulation: { roughness: 'MediumSmooth', thickness: 0.1, conductivity: 0.04, density: 30, specific_heat: 1400 }, Board: { roughness: 'MediumSmooth', thickness: 0.0125, conductivity: 0.25, density: 900, specific_heat: 1000 } },
    Construction: { Light: { outside_layer: 'Board', layer_2: 'Insulation', layer_3: 'Board' } },
    Zone: { Room: { x_origin: 0, y_origin: 0, z_origin: 0, volume: VOL, ceiling_height: Z, floor_area: W * D } },
    'BuildingSurface:Detailed': {
      Floor: surf('Floor', 'Light', [[0, 0, 0], [0, D, 0], [W, D, 0], [W, 0, 0]], 'Adiabatic'),
      Roof: surf('Roof', 'Light', [[0, D, Z], [0, 0, Z], [W, 0, Z], [W, D, Z]]),
      South: surf('Wall', 'Light', [[0, 0, Z], [0, 0, 0], [W, 0, 0], [W, 0, Z]]),
      East: surf('Wall', 'Light', [[W, 0, Z], [W, 0, 0], [W, D, 0], [W, D, Z]]),
      North: surf('Wall', 'Light', [[W, D, Z], [W, D, 0], [0, D, 0], [0, D, Z]]),
      West: surf('Wall', 'Light', [[0, D, Z], [0, D, 0], [0, 0, 0], [0, 0, Z]]),
    },
    People: { Occupants: { zone_or_zonelist_or_space_or_spacelist_name: 'Room', number_of_people_schedule_name: 'Office', number_of_people_calculation_method: 'People', number_of_people: PEOPLE, fraction_radiant: 0.3, sensible_heat_fraction: (ACT - LATENT) / ACT, activity_level_schedule_name: 'Activity' } },
    'ZoneInfiltration:DesignFlowRate': { Leak: { zone_or_zonelist_or_space_or_spacelist_name: 'Room', schedule_name: 'On', design_flow_rate_calculation_method: 'AirChanges/Hour', air_changes_per_hour: ACH, constant_term_coefficient: 1, temperature_term_coefficient: 0, velocity_term_coefficient: 0, velocity_squared_term_coefficient: 0 } },
    'ZoneVentilation:DesignFlowRate': { Vent: { zone_or_zonelist_or_space_or_spacelist_name: 'Room', schedule_name: 'Office', design_flow_rate_calculation_method: 'Flow/Zone', design_flow_rate: VENT, ventilation_type: 'Natural', constant_term_coefficient: 1, temperature_term_coefficient: 0, velocity_term_coefficient: 0, velocity_squared_term_coefficient: 0, minimum_indoor_temperature: -100, maximum_indoor_temperature: 100, delta_temperature: -100, minimum_outdoor_temperature: -100, maximum_outdoor_temperature: 100, maximum_wind_speed: 40 } },
    'ThermostatSetpoint:DualSetpoint': { Band: { heating_setpoint_temperature_schedule_name: 'Heat', cooling_setpoint_temperature_schedule_name: 'Cool' } },
    'ZoneControl:Thermostat': { Stat: { zone_or_zonelist_name: 'Room', control_type_schedule_name: 'Control', control_1_object_type: 'ThermostatSetpoint:DualSetpoint', control_1_name: 'Band' } },
    ...(c === 'D' || c === 'H' ? { 'ZoneControl:Humidistat': { Hstat: { zone_name: 'Room', humidifying_relative_humidity_setpoint_schedule_name: 'Humid', dehumidifying_relative_humidity_setpoint_schedule_name: 'Dehumid' } } } : {}),
    'ZoneHVAC:IdealLoadsAirSystem': { Ideal: il },
    'ZoneHVAC:EquipmentList': { Equip: { load_distribution_scheme: 'SequentialLoad', equipment: [{ zone_equipment_object_type: 'ZoneHVAC:IdealLoadsAirSystem', zone_equipment_name: 'Ideal', zone_equipment_cooling_sequence: 1, zone_equipment_heating_or_no_load_sequence: 1 }] } },
    'ZoneHVAC:EquipmentConnections': { Conn: { zone_name: 'Room', zone_conditioning_equipment_list_name: 'Equip', zone_air_inlet_node_or_nodelist_name: 'Room supply', zone_air_exhaust_node_or_nodelist_name: 'Room exhaust', zone_air_node_name: 'Room air' } },
    'Output:Variable': Object.fromEntries([
      'Zone Mean Air Temperature', 'Zone Air Humidity Ratio', 'Zone Air Relative Humidity', 'Zone Infiltration Mass Flow Rate', 'Zone Ventilation Mass Flow Rate',
      'Zone People Latent Gain Rate', 'Zone Ideal Loads Zone Latent Cooling Energy', 'Zone Ideal Loads Zone Latent Heating Energy', 'Zone Ideal Loads Zone Sensible Cooling Rate',
      'Site Outdoor Air Humidity Ratio', 'Site Outdoor Air Barometric Pressure',
    ].map((n, i) => [`V${i}`, hourly(n)])),
    'OutputControl:Files': { Files: { output_csv: 'Yes' } },
  }
}

function readCsv(file: string) {
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)
  const head = lines[0].split(',')
  const rows = lines.slice(1).map((l) => l.split(','))
  const col = (re: RegExp) => {
    const i = head.findIndex((h) => re.test(h))
    if (i < 0) throw new Error(`no column ${re} in ${head.join(' | ')}`)
    return Float64Array.from(rows, (r) => Number(r[i]))
  }
  return col
}

const pct = (a: number, b: number) => (b === 0 ? null : +((a / b - 1) * 100).toFixed(2))
const out: any = { nza_cooling_coil_supply_c: COIL ? 13 : null, energyplus: '25.2.0', spec: 'docs/briefs/active/135_moisture-and-latent-loads.md (b)', cases: [] }
for (const arg of weathers) {
  const [label, epw] = arg.split('=')
  const weather = await parseEpw(new Uint8Array(fs.readFileSync(epw)))
  const H = weather.hours.count
  // The outdoor humidity ratio at each hour's reading (for the side checks: the run interpolates between hours).
  const wx = { w: Float64Array.from({ length: weather.hours.count }, (_, h) => wAtRh(weather.hours.dry_bulb[h], weather.hours.relative_humidity[h] / 100, weather.hours.pressure[h])) }
  for (const c of ['F', 'D', 'S', 'H'] as const) {
    const dir = path.join(runs, `${label}_${c}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'in.epJSON'), JSON.stringify(epjson(c), null, 1))
    fs.copyFileSync(epw, path.join(dir, 'weather.epw'))
    const r = spawnSync(path.join(epDir, 'energyplus'), ['-w', 'weather.epw', '-d', '.', '-r', 'in.epJSON'], { cwd: dir, encoding: 'utf8' })
    const err = fs.existsSync(path.join(dir, 'eplusout.err')) ? fs.readFileSync(path.join(dir, 'eplusout.err'), 'utf8') : ''
    const severe = (err.match(/\*\* Severe/g) ?? []).length
    if (r.status !== 0 || /Fatal/.test(err)) throw new Error(`${label} ${c}: EnergyPlus failed\n${err.slice(-3000)}`)
    const col = readCsv(path.join(dir, 'eplusout.csv'))
    const T = col(/ROOM:Zone Mean Air Temperature/i), Wep = col(/ROOM:Zone Air Humidity Ratio/i), RHep = col(/ROOM:Zone Air Relative Humidity/i)
    const mInf = col(/ROOM:Zone Infiltration Mass Flow Rate/i), mVent = col(/ROOM:Zone Ventilation Mass Flow Rate/i)
    const latJ = c === 'F' || c === 'H' ? null : col(/IDEAL:Zone Ideal Loads Zone Latent Cooling Energy/i)
    const humJ = c === 'H' ? col(/IDEAL:Zone Ideal Loads Zone Latent Heating Energy/i) : null
    const sens = col(/IDEAL:Zone Ideal Loads Zone Sensible Cooling Rate/i)
    const peopleLat = col(/ROOM:Zone People Latent Gain Rate/i)
    const woEp = col(/Site Outdoor Air Humidity Ratio/i)
    if (T.length !== H) throw new Error(`${label} ${c}: ${T.length} rows`)
    // Our people latent from the same schedule (1 January a Monday, as the RunPeriod states).
    const pW = new Float64Array(H)
    for (let h = 0; h < H; h++) { const dow = Math.floor(h / 24) % 7; pW[h] = dow < 5 ? PEOPLE * LATENT * OFFICE[h % 24] : 0 }
    const dehum: Dehumidify | null = c === 'D' ? { kind: 'max_rh', rh: 0.6 } : c === 'S' ? { kind: 'shr', shr: 0.7, sensible_cooling_w: sens } : null
    const nza = runMoisture({
      hours: H, steps_per_hour: 4, between: 'linear', volume_m3: VOL, capacitance_multiplier: 1, pressure: weather.hours.pressure, outdoor: { dry_bulb: weather.hours.dry_bulb, rh_pct: weather.hours.relative_humidity },
      theta_air: T, paths: [{ line: 'infiltration', id: null, kg_s: mInf, recovery: 0 }, { line: 'mechanical_ventilation', id: 'vent', kg_s: mVent, recovery: 0 }],
      people_latent_w: pW, sources: [], dehumidify: dehum, dehumidify_hours: null, humidify: c === 'H' ? { rh: 0.3 } : null, humidify_hours: null, coil: COIL ? { supply_c: 13, sensible_cooling_w: sens } : null, warmup_days: 7,
    })
    // Side checks: our own volumetric → mass at outdoor density; people latent; outdoor humidity ratio.
    let infOurs = 0, infEp = 0, pOurs = 0, pEp = 0, woD = 0
    for (let h = 0; h < H; h++) {
      infOurs += (ACH * VOL / 3600) * rhoAir(weather.hours.pressure[h], weather.hours.dry_bulb[h], wx.w[h]); infEp += mInf[h]
      pOurs += pW[h]; pEp += peopleLat[h]; woD += Math.abs(wx.w[h] - woEp[h]) / H
    }
    const d = Float64Array.from({ length: H }, (_, h) => Math.abs(nza.w[h] - Wep[h])).sort()
    const meanAbs = d.reduce((a, b) => a + b, 0) / H, p95 = d[Math.floor(0.95 * H)]
    const count = (rh: ArrayLike<number>) => { let hi = 0, lo = 0; for (let h = 0; h < H; h++) { if (rh[h] > 70) hi++; if (rh[h] < 30) lo++ } return { above_70: hi, below_30: lo } }
    const latEp = latJ ? latJ.reduce((a, b) => a + b, 0) / 3.6e6 : null
    const humEp = humJ ? humJ.reduce((a, b) => a + b, 0) / 3.6e6 : null
    const latN = nza.latent_cooling_w.reduce((a, b) => a + b, 0) / 1000, humN = nza.humidification_w.reduce((a, b) => a + b, 0) / 1000
    const row = {
      weather: label, case: c, ep_severe: severe,
      w_mean_abs_diff: +meanAbs.toExponential(3), w_p95_abs_diff: +p95.toExponential(3),
      w_mean: { nza: +(nza.w.reduce((a, b) => a + b, 0) / H).toFixed(6), ep: +(Wep.reduce((a, b) => a + b, 0) / H).toFixed(6) },
      latent_cooling_kwh: latEp == null ? null : { nza: +latN.toFixed(1), ep: +latEp.toFixed(1), diff_pct: pct(latN, latEp) },
      latent_heating_kwh: humEp == null ? null : { nza: +humN.toFixed(1), ep: +humEp.toFixed(1), diff_pct: pct(humN, humEp) },
      rh_hours: { nza: count(nza.rh_pct), ep: count(RHep) },
      side: { infiltration_mass_ours_vs_ep_pct: pct(infOurs, infEp), people_latent_ours_vs_ep_pct: pct(pOurs, pEp), outdoor_w_mean_abs_diff: +woD.toExponential(3) },
      closure_max_kg: nza.closure_max_kg,
    }
    console.log(JSON.stringify(row))
    out.cases.push(row)
  }
}
fs.writeFileSync(outPath, JSON.stringify(out, null, 1))
