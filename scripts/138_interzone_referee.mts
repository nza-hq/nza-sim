/**
 * Brief 138 referee (b): air between rooms, NZA Sim's hourly run against EnergyPlus 25.2 on two rooms side by side.
 * The gates are in docs/briefs/active/138_interzone-air.md (written before any result). Results go to
 * docs/audit/138/referee.json; the report is docs/audit/138/referee.md.
 *
 *   room A  4 × 6 m, 2.7 m high, heated to 20 °C and cooled to 24 °C (ideal loads)
 *   room B  the same, free (no setpoints)
 *   both    the Brief 104 cooled-room constructions and window (validation/energyplus/104_cooled_room_spec.json)
 *   cases   0 no opening; 1 100 l/s each way (one stated transfer that returns; EnergyPlus: the translator's
 *           ZoneCrossMixing, and 1x two ZoneMixing written here); 2 a door 0.9 × 2.1 m, Cd 0.6, always open;
 *           3₀ an extract fan of 100 l/s in B, always on; 3 plus 60 l/s A→B drawn by it (review M2: make-up air)
 *
 * The run takes the app's options (quarter hours, EnergyPlus's films: sim2/run/seam.ts QUARTER_HOUR_OPTIONS); EnergyPlus
 * is given the translator's input (energyplus/toEnergyPlus.ts) plus output variables for the mixing.
 *
 * Run from frontend/:  ENERGYPLUS_DIR=<dir> npx vite-node ../scripts/138_interzone_referee.mts <weather.epw> [<runs dir>]
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseEpw } from '../frontend/src/thermal/engine/epw'
import { runModel } from '../frontend/src/thermal/engine/model'
import { QUARTER_HOUR_OPTIONS } from '../frontend/src/sim2/run/seam'
import { toEnergyPlus } from '../frontend/src/thermal/energyplus/toEnergyPlus'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { buoyancyFlow } from '../frontend/src/thermal/engine/interzone'
import { rhoAir } from '../frontend/src/thermal/engine/airflow'

const root = path.resolve(__dirname, '..')
const [epwPath, runsArg] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-138')
const EP_DIR = process.env.ENERGYPLUS_DIR
if (!EP_DIR) throw new Error('set ENERGYPLUS_DIR')
const epwBytes = new Uint8Array(readFileSync(epwPath))
const weather = await parseEpw(epwBytes)
const SPEC = JSON.parse(readFileSync(path.join(root, 'validation/energyplus/104_cooled_room_spec.json'), 'utf8'))

function document(interzone: unknown[] | null, fanB = false) {
  const layers = (c: number[][]) => c.map(([d, k, cp, rho]) => (rho > 0 ? { kind: 'Material', thickness: d, conductivity: k, density: rho, specific_heat: cp } : { kind: 'Material:NoMass', thermal_resistance: d / k }))
  const lib: Record<string, any> = {
    wall: { layers: layers(SPEC.constructions.wall) }, roof: { layers: layers(SPEC.constructions.roof) },
    floor: { layers: layers(SPEC.constructions.floor) }, partition: { layers: layers(SPEC.constructions.partition) },
    window: { u_value_W_per_m2K: SPEC.window.u_w_per_m2k, g_value: SPEC.window.shgc, layers: [] },
  }
  const D = SPEC.depth_m, Hh = SPEC.height_m, ia = SPEC.inside_solar_absorptance
  const outside = (id: string, zone: string, kind: string, area: number, az: number | null, tilt: number, key: string, x: Record<string, unknown> = {}) => ({
    id, kind, zone_a: zone, zone_b: 'outside', facade: null, area_m2: area, azimuth_deg: az, tilt_deg: tilt, construction_ref: { key },
    g_value: null, openings: [], solar_absorptance: SPEC.solar_absorptance, thermal_emissivity: SPEC.thermal_emissivity, frame_fraction: null,
    inside_solar_absorptance: ia, inside_solar_absorptance_b: null, faces_up: null, ...x,
  })
  const rooms = [
    { id: 'A', x0: 0, x1: 4, heat_c: 20, cool_c: 24 },
    { id: 'B', x0: 4, x1: 8, heat_c: null, cool_c: null },
  ]
  const surfaces: any[] = []
  const zones = rooms.map((r, i) => {
    const w = r.x1 - r.x0, win = 1.5 * SPEC.window.height_m
    const own = [
      outside(`${r.id}_south`, r.id, 'wall', w * Hh - win, 180, 90, 'wall'),
      outside(`${r.id}_north`, r.id, 'wall', w * Hh, 0, 90, 'wall'),
      outside(`${r.id}_roof`, r.id, 'roof', w * D, null, 0, 'roof'),
      outside(`${r.id}_floor`, r.id, 'floor', w * D, null, 180, 'floor', { solar_absorptance: 0 }),
      outside(`${r.id}_window`, r.id, 'glazing', win, 180, 90, 'window', { solar_absorptance: null, frame_fraction: 0, inside_solar_absorptance: null }),
      outside(`${r.id}_${i === 0 ? 'west' : 'east'}`, r.id, 'wall', D * Hh, i === 0 ? 270 : 90, 90, 'wall'),
    ]
    surfaces.push(...own)
    return {
      id: r.id, name: r.id, floor: 0, storeys: 1, polygon: [[r.x0, 0], [r.x1, 0], [r.x1, D], [r.x0, D]], area_m2: w * D, height_m: Hh, use_type: 'test', rooms: null,
      profile_refs: { occupancy: null, lighting: [], equipment: [], auxiliary: [] },
      setpoints: { heat_c: r.heat_c, cool_c: r.cool_c, setback_c: null, hours_ref: null, control_strategy: 'active_setpoint' },
      ventilation: fanB && r.id === 'B' ? [{ id: 'fan', kind: 'mev', enabled: true, flow_rate: 100, flow_rate_basis: 'constant', recovery_sensible_pct: null, control_schedule_ref: 'always_on', legacy_v25: null }] : [], infiltration_q50: null, infiltration_ach: 0.3, internal_heat_capacity_j_per_k_m2: 10000, emitters: [],
      surfaces: own.map((s) => s.id),
    }
  })
  surfaces.push({
    id: 'A_to_B', kind: 'partition', zone_a: 'A', zone_b: 'B', facade: null, area_m2: D * Hh, azimuth_deg: null, tilt_deg: 90,
    construction_ref: { key: 'partition' }, g_value: null, openings: [], solar_absorptance: null, thermal_emissivity: null, frame_fraction: null,
    inside_solar_absorptance: ia, inside_solar_absorptance_b: ia, faces_up: null,
  })
  zones[0].surfaces.push('A_to_B'); zones[1].surfaces.push('A_to_B')
  const doc = ModelDocument.parse({
    schema_version: '2.12',
    building: { id: 'two-rooms', name: 'Two rooms', decoded_building_key: null, site: { lat: weather.header.latitude, lon: weather.header.longitude, name: weather.header.city, exposure: null, terrain: 'urban', ground: { method: 'annual_mean_outdoor' } }, orientation_deg: 0, reported_floor_area_m2: null, thermal_bridging: { mode: 'absent', multiplier: null, alpha_pct: null }, thermal_mass: { mode: null, category: null }, opening_defaults: {}, air: { method: 'today', exponent: null, single_sided_turbulence: null } },
    zones, surfaces, system_groups: [], profiles: [],
    services: { heating: { setpoint_mode: 'follow_comfort', setpoint_c: null }, cooling: { setpoint_mode: 'follow_comfort', setpoint_c: null }, dhw: { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null } },
    weather_ref: { kind: 'epw', station_id: weather.header.wmo, file_name: path.basename(epwPath), file_hash: weather.sha256 },
    library_refs: [],
    ...(interzone ? { interzone_air: interzone } : {}),
  })
  return { doc, lib }
}

const CASES: Record<string, unknown[] | null> = {
  c0: null,
  c1: [{ id: 'x', kind: 'transfer', zone_a: 'A', zone_b: 'B', transfer: { from_zone: 'A', flow_ls: 100, hours_ref: 'always_on', balance: 'returns' } }],
  c2: [{ id: 'door', kind: 'door', zone_a: 'A', zone_b: 'B', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 1, hours_ref: 'always_on', transfer: null }],
  c3_0: null,
  c3: [{ id: 'x', kind: 'transfer', zone_a: 'A', zone_b: 'B', transfer: { from_zone: 'A', flow_ls: 60, hours_ref: 'always_on', balance: 'receiver_extract' } }],
}

const EXTRA = ['Zone Mixing Sensible Heat Gain Energy', 'Zone Mixing Sensible Heat Loss Energy', 'Zone Mixing Mass Flow Rate', 'Zone Air Humidity Ratio', 'Zone Mean Air Temperature', 'Zone Ideal Loads Supply Air Sensible Heating Energy', 'Zone Ideal Loads Supply Air Sensible Cooling Energy']

function runEp(label: string, input: ReturnType<typeof toEnergyPlus>, edit?: (ep: any) => void) {
  const dir = path.join(runs, label)
  mkdirSync(dir, { recursive: true })
  const ep = structuredClone(input.epjson) as any
  delete ep['Output:Variable']
  ep['Output:Variable'] = Object.fromEntries(EXTRA.map((v, i) => [`ov${i}`, { key_value: '*', variable_name: v, reporting_frequency: 'Hourly' }]))
  edit?.(ep)
  writeFileSync(path.join(dir, 'in.epJSON'), JSON.stringify(ep))
  writeFileSync(path.join(dir, 'schedules.csv'), input.schedules_csv)
  writeFileSync(path.join(dir, 'weather.epw'), epwBytes)
  const p = spawnSync(path.join(EP_DIR!, 'energyplus'), ['-w', 'weather.epw', '-d', '.', 'in.epJSON'], { cwd: dir, encoding: 'utf8' })
  const err = readFileSync(path.join(dir, 'eplusout.err'), 'utf8')
  const severe = (err.match(/\*\* Severe {2}\*\*/g) || []).length
  if (p.status !== 0) throw new Error(`${label}: EnergyPlus failed\n${err.slice(-3000)}`)
  const j = JSON.parse(readFileSync(path.join(dir, 'eplusout_hourly.json'), 'utf8'))
  const out: Record<string, Record<string, number[]>> = {}
  j.Cols.forEach((c: any, k: number) => {
    const i = c.Variable.indexOf(':')
    const key = c.Variable.slice(0, i).replace(/ IDEAL LOADS$/i, '').toUpperCase(), name = c.Variable.slice(i + 1).replace(/ \[.*$/, '')
    ;(out[key] ??= {})[name] = j.Rows.map((r: any) => Object.values(r)[0][k] as number)
  })
  return { out, severe, warnings: (err.match(/\*\* Warning \*\*/g) || []).length }
}

const sum = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s }
const mean = (a: ArrayLike<number>) => sum(a) / a.length
const rms = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s / a.length) }
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }
const kwhJ = (a: number[]) => sum(a) / 3.6e6

const results: Record<string, any> = {}
for (const [label, iz] of Object.entries(CASES)) {
  const { doc, lib } = document(iz, label.startsWith('c3'))
  const ours = runModel(doc, weather, lib, QUARTER_HOUR_OPTIONS)
  const input = toEnergyPlus(doc, weather, lib, ours)
  const izLine = (zi: number) => sum(ours.zones[zi].breakdown.filter((l) => l.term === 'interzone_air').map((l) => l.kwh))
  const record = (tag: string, ep: ReturnType<typeof runEp>) => {
    const A = ep.out.Z1, B = ep.out.Z2
    const epMixB = B['Zone Mixing Sensible Heat Gain Energy'] ? kwhJ(B['Zone Mixing Sensible Heat Gain Energy']) - kwhJ(B['Zone Mixing Sensible Heat Loss Energy']) : 0
    const epMixA = A['Zone Mixing Sensible Heat Gain Energy'] ? kwhJ(A['Zone Mixing Sensible Heat Gain Energy']) - kwhJ(A['Zone Mixing Sensible Heat Loss Energy']) : 0
    results[tag] = {
      ep_severe: ep.severe, ep_warnings: ep.warnings,
      A: { heating_kwh: [ours.zones[0].annual.heating_kwh, kwhJ(A['Zone Ideal Loads Supply Air Sensible Heating Energy'])], cooling_kwh: [ours.zones[0].annual.cooling_kwh, kwhJ(A['Zone Ideal Loads Supply Air Sensible Cooling Energy'])], air_into_kwh: [izLine(0), epMixA] },
      B: { mean_c: [ours.zones[1].annual.theta_air_c.mean, mean(B['Zone Mean Air Temperature'])], rms_k: rms(ours.zones[1].hourly.theta_air_c, B['Zone Mean Air Temperature']), air_into_kwh: [izLine(1), epMixB], min_c: [ours.zones[1].annual.theta_air_c.min, Math.min(...B['Zone Mean Air Temperature'])], max_c: [ours.zones[1].annual.theta_air_c.max, Math.max(...B['Zone Mean Air Temperature'])] },
      notes: input.notes.filter((n) => /between rooms/.test(n)),
      make_up_kwh: ours.zones.map((z) => sum(z.breakdown.filter((l) => l.term === 'transfer_make_up').map((l) => l.kwh))),
      building_air_sum_kwh: ours.zones.reduce((s, z) => s + sum(z.breakdown.filter((l) => l.term === 'interzone_air' || l.term === 'transfer_make_up').map((l) => l.kwh)), 0),
    }
    return { A, B }
  }
  const ep = runEp(label, input)
  const { A, B } = record(label, ep)
  if (label === 'c1') {
    // 1x: two opposing ZoneMixing in place of the ZoneCrossMixing.
    const epx = runEp('c1x', input, (e) => {
      const [name] = Object.keys(e.ZoneCrossMixing ?? {})
      const sched = e.ZoneCrossMixing[name].schedule_name
      delete e.ZoneCrossMixing
      const m = (to: string, from: string) => ({ zone_or_space_name: to, schedule_name: sched, design_flow_rate_calculation_method: 'Flow/Zone', design_flow_rate: 0.1, source_zone_or_space_name: from })
      e.ZoneMixing = { ab: m('Z2', 'Z1'), ba: m('Z1', 'Z2') }
    })
    record('c1x', epx)
  }
  if (label === 'c2') {
    // Formula check: EnergyPlus's hourly door flow ÷ ours evaluated at EnergyPlus's own hourly room temperatures.
    const ratios: number[] = []
    const mdot = B['Zone Mixing Mass Flow Rate'], wA = A['Zone Air Humidity Ratio']
    for (let h = 0; h < 8760; h++) {
      const ta = A['Zone Mean Air Temperature'][h], tb = B['Zone Mean Air Temperature'][h], dT = Math.abs(ta - tb)
      if (dT < 0.5) continue
      const dense = Math.min(ta, tb), wD = ta < tb ? wA[h] : B['Zone Air Humidity Ratio'][h]
      const vEp = mdot[h] / ((1 + wD) * rhoAir(weather.hours.pressure[h], dense, wD))
      const vOurs = buoyancyFlow(0.6, 0.9, 2.1, dT, 0.5 * (ta + tb) + 273.15)
      ratios.push(vEp / vOurs)
    }
    results.c2.formula = { hours: ratios.length, median_ratio_ep_over_ours: median(ratios), p10: [...ratios].sort((a, b) => a - b)[Math.floor(ratios.length * 0.1)], p90: [...ratios].sort((a, b) => a - b)[Math.floor(ratios.length * 0.9)], expected: 0.221 * 3 / 0.6 }
  }
}

// Gates (brief 138, written before results).
const pct = (a: number, b: number) => (a / b - 1) * 100
const AHC = (r: any, i: 0 | 1) => r.A.heating_kwh[i] + r.A.cooling_kwh[i]
const g: Record<string, any> = {}
g.b1_heat_into_B_pct = pct(results.c1.B.air_into_kwh[0], results.c1.B.air_into_kwh[1]); g.b1_heat_pass = Math.abs(g.b1_heat_into_B_pct) <= 5
g.b1_B_mean_dk = results.c1.B.mean_c[0] - results.c1.B.mean_c[1]; g.b1_mean_pass = Math.abs(g.b1_B_mean_dk) <= 0.5
g.b1_B_rms_k = results.c1.B.rms_k; g.b1_rms_pass = g.b1_B_rms_k <= 1.0
const dOurs = AHC(results.c1, 0) - AHC(results.c0, 0), dEp = AHC(results.c1, 1) - AHC(results.c0, 1)
g.b1_change_A_kwh = [dOurs, dEp]; g.b1_change_pct = pct(dOurs, dEp); g.b1_change_pass = Math.abs(g.b1_change_pct) <= 10
g.b2_formula_ratio = results.c2.formula.median_ratio_ep_over_ours; g.b2_formula_pass = Math.abs(g.b2_formula_ratio - 1.105) <= 0.02
g.b2_heat_into_B_pct = pct(results.c2.B.air_into_kwh[0], results.c2.B.air_into_kwh[1]); g.b2_heat_pass = Math.abs(g.b2_heat_into_B_pct) <= 15
g.b2_B_mean_dk = results.c2.B.mean_c[0] - results.c2.B.mean_c[1]; g.b2_mean_pass = Math.abs(g.b2_B_mean_dk) <= 0.5
g.b2_change_A_kwh_recorded = [AHC(results.c2, 0) - AHC(results.c0, 0), AHC(results.c2, 1) - AHC(results.c0, 1)]
g.c1x_vs_c1_ep_heat_into_B = [results.c1.B.air_into_kwh[1], results.c1x.B.air_into_kwh[1]]
// Review M2 (gates written before results, brief 138 "Review fix M2 and L12").
g.b3_heat_into_B_pct = pct(results.c3.B.air_into_kwh[0], results.c3.B.air_into_kwh[1]); g.b3_heat_pass = Math.abs(g.b3_heat_into_B_pct) <= 5
g.b3_B_mean_dk = results.c3.B.mean_c[0] - results.c3.B.mean_c[1]; g.b3_mean_pass = Math.abs(g.b3_B_mean_dk) <= 0.5
g.b3_B_rms_k = results.c3.B.rms_k; g.b3_rms_pass = g.b3_B_rms_k <= 1.0
const d3Ours = AHC(results.c3, 0) - AHC(results.c3_0, 0), d3Ep = AHC(results.c3, 1) - AHC(results.c3_0, 1)
g.b3_change_A_kwh = [d3Ours, d3Ep]; g.b3_change_pct = pct(d3Ours, d3Ep); g.b3_change_pass = Math.abs(g.b3_change_pct) <= 10
g.b3_building_air_sum_kwh = results.c3.building_air_sum_kwh
const report = { weather: { file: path.basename(epwPath), sha256: weather.sha256 }, options: 'QUARTER_HOUR_OPTIONS', results, gates: g }
mkdirSync(path.join(root, 'docs/audit/138'), { recursive: true })
writeFileSync(path.join(root, 'docs/audit/138/referee.json'), JSON.stringify(report, (_k, v) => (typeof v === 'number' ? +v.toFixed(4) : v), 1))
console.log(JSON.stringify(g, null, 1))
