/**
 * Brief 134 (b): fans that follow the airflow against EnergyPlus (validation/energyplus/134_fan_referee.py,
 * 134_fan_spec.json; the gates are the spec's, written before either program ran).
 *
 * Brief 104's cooled room at REFEREE_OPTIONS with the spec's people (no sensible heat) and ventilation: west the heat
 * (constant, DCV on the people, DCV on CO₂), east the fan (600 Pa at 0.6, each curve). Results to docs/audit/134/engine.json.
 */
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { REFEREE_OPTIONS, runModel } from '../model'
import { readEntryKwh, runSystems } from '../systems'
import { zoneVentilation } from '../ventilation'
import { ENGINE_CONSTANTS as K } from '../constants'
import { ModelDocument } from '../../schema/model'
import { cooledRoomDocument } from './cooledRoom'
import { MOS, readMos } from './denver'

const W = readMos(fs.readFileSync(MOS))
const H = W.hours.count
const repo = (p: string) => new URL(`../../../../../${p}`, import.meta.url)
const specFile = fs.readFileSync(repo('validation/energyplus/134_fan_spec.json'))
const S = JSON.parse(specFile.toString())
const EP_FILE = repo('docs/audit/134/energyplus.json')
const HAVE_EP = fs.existsSync(EP_FILE)

function document(west: string, east: string) {
  const { doc, lib } = cooledRoomDocument()
  const d: any = structuredClone(doc)
  const o = S.occupancy
  d.profiles.push(
    { id: 'occ', kind: 'occupancy', density: { value: o.people_per_m2, basis: 'per_m2' }, occupancy_rate: 1, sensible_w_per_person: o.sensible_w_per_person, radiant_fraction: 0.3, schedule: { weekday: o.weekday, saturday: o.saturday, sunday: o.sunday } },
    { id: 'fan_hours', kind: 'schedule', day_types: S.east_fan.fan_hours },
  )
  d.system_groups = [
    { id: 'boiler', service: 'heating', zones: ['west', 'east'], enabled: true, share_pct: 100, source: 'gas', efficiency_metric: 0.9 },
    { id: 'chiller', service: 'cooling', zones: ['middle'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 3 },
  ]
  const base = { kind: S.ventilation.kind, enabled: true, flow_rate: S.ventilation.flow_l_s_per_person, flow_rate_basis: 'per_person', recovery_sensible_pct: S.ventilation.recovery_sensible_pct, legacy_v25: null }
  const wc = S.west_heat_cases[west.replace('_noinf', '')]  // the diagnosis run is the CO₂ case (its E+ room has no infiltration)
  const r = JSON.parse(fs.readFileSync(EP_FILE, 'utf8')).r as number
  const westVent: any = { id: 'west_mvhr', ...base, sfp_w_per_l_s: 1, runs: wc.runs, demand_min_fraction: wc.demand_min_fraction ?? null, control_schedule_ref: wc.control_schedule_ref ?? 'always_on' }
  // The spec's density note: the run's CO₂ per person is EnergyPlus's (12 W × 3.82e-7 m³/s per W) ÷ r.
  if (wc.co2) westVent.demand_co2 = { setpoint_ppm: wc.co2.setpoint_ppm, outdoor_ppm: wc.co2.outdoor_ppm, l_s_per_person: (12 * 3.82e-7 * 1000) / r }
  const ef = S.east_fan, ec = ef.cases[east]
  const eastVent: any = {
    // EnergyPlus's bench has one fan, so the run's entry is a one-fan system (extract only, no recovery: the same air as
    // the spec's MVHR at 0 %); an MVHR states both its fans (review M3).
    id: 'east_mvhr', ...base, kind: 'mev', recovery_sensible_pct: null, sfp_w_per_l_s: null, runs: ec.runs,
    demand_min_fraction: ec.runs === 'demand' ? ef.demand_min_fraction : null, control_schedule_ref: ec.runs === 'demand' ? 'fan_hours' : 'always_on',
    fan: { pressure_pa: ef.pressure_pa, total_efficiency: ef.total_efficiency, part_load: ec.part_load, static_fraction: ec.static_fraction ?? null },
  }
  for (const z of d.zones) if (z.id !== 'middle') z.profile_refs.occupancy = 'occ'
  d.zones[0].ventilation = [westVent]
  d.zones[2].ventilation = [eastVent]
  return { doc: ModelDocument.parse(d), lib }
}

describe.skipIf(!HAVE_EP)('Brief 134 (b): fans and their air against EnergyPlus', () => {
  it('the spec\'s gates (fan annual 1 %, hourly 2 % of design; west air 1 % / 15 %, heating saving 10 % / 20 %)', () => {
    const EP = JSON.parse(fs.readFileSync(EP_FILE, 'utf8'))
    expect(EP.spec_sha256).toBe(createHash('sha256').update(specFile).digest('hex'))
    const G = S.gates
    const out: Record<string, any> = { runs: {} }
    const westHeat: Record<string, number> = {}, westAir: Record<string, number> = {}
    const pct = (a: number, b: number) => (a / b - 1) * 100
    for (const name of Object.keys(EP.runs)) {
      const [west, east] = name.split('__')
      const { doc, lib } = document(west, east)
      const res = runModel(doc, W, lib, { ...REFEREE_OPTIONS, ventilation: 'document', internal_gains: 'profiles' })
      const sys = runSystems(doc, res, W.hours)
      if (!sys.ok) throw new Error(JSON.stringify(sys.missing))
      // The run's own CO₂ balance counts its leakage (ZoneResults.co2_air). The diagnosis run (EnergyPlus room without
      // infiltration) keeps the comparison it was added for: the balance with no leakage counted.
      const vent = zoneVentilation(doc, W.hours, name.includes('noinf') ? undefined : res.zones.map((z) => z.co2_air?.m3s ?? null))
      const wv = vent[0][0]
      expect(wv.recovery).toBe(0)
      let air = 0
      for (let h = 0; h < H; h++) air += wv.h_w_per_k[h]
      const ep = EP.runs[name]
      const epAir = ep.west_oa_w_per_k.reduce((a: number, b: number) => a + b, 0)
      const fanW = sys.systems.ungrouped.find((u) => u.end_use === 'fans' && u.entry_id === 'east_mvhr')!.w
      const fan = sys.systems.fans.find((f) => f.id === 'east_mvhr')!
      let maxDiff = 0
      for (let h = 0; h < H; h++) maxDiff = Math.max(maxDiff, Math.abs(fanW[h] - ep.fan_w[h]))
      const kwh = readEntryKwh(sys.systems, 'fans', 'east_mvhr')
      westHeat[west] = res.zones[0].annual.heating_kwh; westAir[west] = air
      out.runs[name] = {
        fan: { engine_kwh: kwh, ep_kwh: ep.fan_kwh, diff_pct: pct(kwh, ep.fan_kwh), engine_design_w: fan.design_w, ep_design_w: ep.fan_design_w, max_hourly_abs_w: maxDiff, max_hourly_pct_of_design: (maxDiff / fan.design_w) * 100, method: fan.method },
        west: { engine_heating_kwh: res.zones[0].annual.heating_kwh, ep_heating_kwh: ep.west_heating_kwh, engine_air_w_per_k_h: air, ep_air_w_per_k_h: epAir, air_diff_pct: pct(air, epAir) },
      }
    }
    const epHeat = (w: string) => EP.runs[Object.keys(EP.runs).find((n) => n.startsWith(`${w}__`))!].west_heating_kwh
    const saving = (w: string) => ({ engine_kwh: westHeat.constant - westHeat[w], ep_kwh: epHeat('constant') - epHeat(w) })
    out.saving = { dcv_occupancy: saving('dcv_occupancy'), dcv_co2: saving('dcv_co2') }
    for (const k of ['dcv_occupancy', 'dcv_co2'] as const) out.saving[k].diff_pct = pct(out.saving[k].engine_kwh, out.saving[k].ep_kwh)
    out.constant_air = { engine: westAir.constant, ep: EP.runs.constant__constant_volume.west_oa_w_per_k.reduce((a: number, b: number) => a + b, 0) }
    fs.writeFileSync(repo('docs/audit/134/engine.json'), JSON.stringify(out, null, 1) + '\n')
    for (const [name, r] of Object.entries<any>(out.runs)) {
      expect(Math.abs(r.fan.diff_pct), `${name} fan annual`).toBeLessThanOrEqual(G.fan_annual_kwh_pct)
      expect(r.fan.max_hourly_pct_of_design, `${name} fan hourly`).toBeLessThanOrEqual(G.fan_hourly_max_abs_pct_of_design)
      if (name.startsWith('dcv_occupancy')) expect(Math.abs(r.west.air_diff_pct), `${name} west air`).toBeLessThanOrEqual(G.west_oa_annual_w_per_k_pct)
    }
    expect(Math.abs(out.saving.dcv_occupancy.diff_pct)).toBeLessThanOrEqual(G.west_dcv_heating_saving_pct)
    // CO₂: the first run failed this gate (+27.2 %, leakage not counted; docs/audit/134/referee.md). With the run's
    // leakage counted (follow-up, same gate, EnergyPlus not re-tuned) it is tested as written. The diagnosis run
    // compares the balance without leakage against EnergyPlus's room without infiltration.
    expect(Math.abs(out.runs.dcv_co2__proportional.west.air_diff_pct)).toBeLessThanOrEqual(G.west_co2_oa_annual_w_per_k_pct)
    expect(Math.abs(out.runs.dcv_co2_noinf__proportional.west.air_diff_pct)).toBeLessThanOrEqual(G.west_co2_oa_annual_w_per_k_pct)
    expect(Math.abs(out.saving.dcv_co2.diff_pct)).toBeLessThanOrEqual(G.west_co2_heating_saving_pct)
    expect(K.rho_c_air).toBe(1188)
  }, 600_000)
})
