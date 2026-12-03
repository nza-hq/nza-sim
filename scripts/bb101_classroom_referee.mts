/**
 * Dec 2026 (BB101 overheating): the teaching block's classroom as a referee room (validation/energyplus/
 * bb101_classroom_spec.json), Engine 2 against EnergyPlus AirflowNetwork (bb101_classroom_referee.py's JSON). The room
 * is built as the Brief 115 office is (officeBox.ts: airBoxDocument + hours, gain, window rule), from this spec. BB101
 * (2018) criteria, category II, from each side's own operative temperature, through the one assessment (comfort.ts).
 *
 * Run from frontend/: npx vite-node ../scripts/bb101_classroom_referee.mts <Gatwick IWEC epw> <energyplus.json> <out.json>
 */
import fs from 'node:fs'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { REFEREE_OPTIONS, runModel, type RunOptions } from '../frontend/src/thermal/engine/model'
import { parseEpw } from '../frontend/src/thermal/engine/epw'
import { assessAdaptive } from '../frontend/src/thermal/engine/comfort'
import { airBoxDocument } from '../frontend/src/thermal/engine/__tests__/airBox'

const [epwPath, epPath, outPath] = process.argv.slice(2)
const S = JSON.parse(fs.readFileSync(process.env.BB101_SPEC ?? new URL('../validation/energyplus/bb101_classroom_spec.json', import.meta.url), 'utf8'))
const EP = JSON.parse(fs.readFileSync(epPath!, 'utf8'))
const W = await parseEpw(new Uint8Array(fs.readFileSync(epwPath!)))
const OPTS: RunOptions = { ...REFEREE_OPTIONS, time_step: { steps_per_hour: 4, theta_e_between: 'linear' }, internal_gains: 'profiles' }

function classroom(caseName: string) {
  const c = S.cases[caseName]
  const { doc: base, lib } = airBoxDocument(caseName, S)
  const d: any = structuredClone(base)
  d.building.site = { ...d.building.site, lat: S.weather.lat, lon: S.weather.lon, name: 'London Gatwick' }
  d.weather_ref = { kind: 'epw', station_id: S.weather.station_id, file_name: S.weather.file, file_hash: S.weather.sha256 }
  d.profiles.push(
    { id: 'hours', kind: 'schedule', label: 'Teaching hours', day_types: S.hours },
    { id: 'always', kind: 'schedule', label: 'Every hour', day_types: { weekday: Array(24).fill(1), saturday: Array(24).fill(1), sunday: Array(24).fill(1) } },
    {
      id: 'gain', kind: 'equipment', schedule: S.gain.schedule, relationship_to_occupancy: 'independent', area_share: 1, gain_fraction: 1,
      active: { value: S.gain.w_per_m2, unit: 'w_per_m2' }, baseload: { value: 0, unit: 'w_per_m2' }, radiant_fraction: S.gain.radiant_fraction,
    },
  )
  const z = d.zones[0]
  z.profile_refs.equipment = ['gain']
  z.setpoints = { heat_c: S.heat_c, cool_c: null, setback_c: S.setback_c, hours_ref: 'hours', control_strategy: 'active_setpoint' }
  const ctl = d.controls[0]
  const m = c.modulation ? { full_open_below_dk: S.modulation.lower_dk, min_open_above_dk: S.modulation.upper_dk, min_fraction: S.modulation.min_fraction } : null
  if (c.control === 'shut') Object.assign(ctl, { rule: 'temperature', open_fraction: 0, open_above_c: S.rule.open_above_c, modulation: null })
  else if (c.control === 'temperature_in_hours') Object.assign(ctl, { rule: 'temperature', open_fraction: 1, open_above_c: S.rule.open_above_c, modulation: m, hours_ref: 'hours' })
  else if (c.control === 'temperature_any_hour') Object.assign(ctl, { rule: 'temperature', open_fraction: 1, open_above_c: S.rule.open_above_c, modulation: m, hours_ref: null })
  else throw new Error(`unknown control ${c.control}`)
  if (c.min_outdoor_c != null) ctl.open_min_outdoor_c = c.min_outdoor_c
  // The box's window is the spec's (the block's double low-e), as the EnergyPlus side builds it; airBox lends the Brief 104 room's.
  const L: any = structuredClone(lib)
  L.window = { ...L.window, u_value_W_per_m2K: S.window.u_w_per_m2k, g_value: S.window.shgc }
  return { doc: ModelDocument.parse(d), lib: L }
}

const occ = new Float64Array(8760)
for (let d = 0; d < 365; d++) for (let h = 0; h < 24; h++) occ[d * 24 + h] = d % 7 < 5 ? S.occupied.weekday[h] : 0
const bb = (op: ArrayLike<number>) => {
  const a = assessAdaptive({ operative_c: op, outdoor_c: W.hours.dry_bulb, occupied: occ, category: 'II', method: 'bb101' })
  return { he: a.criterion1.hours, we_max: a.criterion2.worst_day_we, days_we_over_6: a.criterion2.days_over, dt_max: a.criterion3.max_delta_k, failed: a.failed_count, pass: a.pass, pass_tm52: a.pass_tm52, top_max: +a.max_operative_c.toFixed(2) }
}
const sum = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s }
const out: Record<string, any> = {}
for (const n of Object.keys(S.cases)) {
  const { doc, lib } = classroom(n)
  const z = runModel(doc, W, lib, OPTS).zones[0]
  const h = EP.cases[n].hourly
  out[n] = {
    engine: { heat_kwh: +(sum(z.hourly.heating_w) / 1000).toFixed(1), hours_open: Array.from(z.air!.window_open_fraction).filter((x) => x > 0).length, inflow_t: +(sum(z.air!.inflow_kg_per_h) / 1000).toFixed(1), bb101: bb(z.hourly.theta_operative_c) },
    energyplus: { heat_kwh: +(sum(h.heat_wh) / 1000).toFixed(1), hours_open: h.open_factor.filter((x: number) => x > 0).length, inflow_t: +(sum(h.inflow_kg) / 1000).toFixed(1), bb101: bb(h.theta_op_c) },
  }
  if (process.env.BB101_DIAG) {
    // Heating in hours the windows were open at all, and in hours shut, each side (diagnostic only).
    const split = (heat: ArrayLike<number>, open: ArrayLike<number>) => { let o = 0, s = 0, oh = 0; for (let i = 0; i < heat.length; i++) { if (open[i] > 0) { o += heat[i]; oh++ } else s += heat[i] }; return { open_h: oh, heat_open_kwh: +(o / 1000).toFixed(1), heat_shut_kwh: +(s / 1000).toFixed(1) } }
    out[n].diag = { engine: split(z.hourly.heating_w, z.air!.window_open_fraction), energyplus: split(h.heat_wh, h.open_factor), engine_open_sum: +sum(z.air!.window_open_fraction).toFixed(1), ep_open_sum: +sum(h.open_factor).toFixed(1) }
  }
  if (process.env.BB101_DIAG) {
    const djf = (i: number) => i < 1416 || i >= 8016
    let eo = 0, po = 0, ea = 0, pa = 0, nn = 0, eh = 0, ph = 0
    for (let i = 0; i < 8760; i++) if (djf(i)) { if (z.air!.window_open_fraction[i] > 0) eo++; if (h.open_factor[i] > 0) po++; eh += z.hourly.heating_w[i]; ph += h.heat_wh[i]; if (occ[i] > 0) { ea += z.hourly.theta_air_c[i]; pa += h.theta_air_c[i]; nn++ } }
    console.log('DJF', n, { open_h: [eo, po], heat_kwh: [+(eh / 1000).toFixed(0), +(ph / 1000).toFixed(0)], occ_air: [+(ea / nn).toFixed(2), +(pa / nn).toFixed(2)] })
  }
  if (process.env.BB101_DIAG && n === 'passive' && process.env.BB101_DAYS) {
    for (const d of [15, 16, 45]) for (let hh = 7; hh < 18; hh++) { const i = d * 24 + hh; console.log(`d${d} h${hh} te ${W.hours.dry_bulb[i].toFixed(1)} | eng air ${z.hourly.theta_air_c[i].toFixed(2)} open ${z.air!.window_open_fraction[i].toFixed(2)} heat ${z.hourly.heating_w[i].toFixed(0)} | ep air ${h.theta_air_c[i].toFixed(2)} open ${(h.open_factor[i] / S.window.openable_fraction).toFixed(2)} heat ${h.heat_wh[i].toFixed(0)}`) }
  }
  console.log(n, JSON.stringify(out[n]))
}
fs.writeFileSync(outPath!, JSON.stringify({ spec_sha256: EP.spec_sha256, weather_sha256: EP.weather_sha256, cases: out }, null, 1) + '\n')
