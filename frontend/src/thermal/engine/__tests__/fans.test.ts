/**
 * Brief 134 (a): fans that follow the airflow, by hand (docs/briefs/active/134_fans-follow-airflow.md, the table).
 *
 * The cooled room's three zones with stated hourly demand (as pumps.test.ts), the west room with a 30 l/s fan. Every
 * figure is worked out on paper from the published curve or law; nothing is fitted.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ModelDocument } from '../../schema/model'
import type { ModelResults } from '../results'
import { demandShare, partLoadFraction, sfpCategory, sfpFromPressure } from '../fans'
import { readEntryKwh, runSystems, type SystemsResults } from '../systems'
import { zoneVentilation } from '../ventilation'
import { REFEREE_OPTIONS, runModel } from '../model'
import { ENGINE_CONSTANTS as K } from '../constants'
import { cooledRoomDocument } from './cooledRoom'
import { MOS, readMos } from './denver'

const W = readMos(fs.readFileSync(MOS))
const H = W.hours.count
const zero = () => new Float64Array(H)

/** West with a 30 l/s MEV, people present 0.5 for 5 h and 1.0 for 5 h each weekday; no heating or cooling groups. */
function setup(vent: object = {}) {
  const d: any = structuredClone(cooledRoomDocument().doc)
  const wk = [0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]
  d.profiles.push({ id: 'occ', kind: 'occupancy', density: { value: 3, basis: 'total' }, occupancy_rate: 1, sensible_w_per_person: 0, radiant_fraction: 0.3, schedule: { weekday: wk, saturday: Array(24).fill(0), sunday: Array(24).fill(0) } })
  d.zones[0].profile_refs.occupancy = 'occ'
  d.zones[0].ventilation = [{ id: 'fan', kind: 'mev', enabled: true, flow_rate: 30, flow_rate_basis: 'constant', sfp_w_per_l_s: 1, recovery_sensible_pct: null, control_schedule_ref: 'always_on', runs: 'demand', demand_min_fraction: 0, legacy_v25: null, ...vent }]
  return d
}
const noDemand = (doc: any) => ({ zones: doc.zones.map((z: any) => ({ zone_id: z.id, hourly: { heating_w: zero(), cooling_w: zero() }, annual: { heating_kwh: 0, cooling_kwh: 0 } })) }) as unknown as ModelResults
const run = (d: any) => runSystems(ModelDocument.parse(d), noDemand(d), W.hours)
const ok = (d: any): SystemsResults => { const r = run(d); if (!r.ok) throw new Error(JSON.stringify(r.missing)); return r.systems }
const missing = (d: any) => { const r = run(d); if (r.ok) throw new Error('expected a refusal'); return r.missing.map((m) => m.path) }

describe('Brief 134 (a): the curves and the SFP, by hand', () => {
  it('each part-load curve at 0.25, 0.5, 0.75 and 1 (the brief\'s table, 1e-9)', () => {
    const table: [number, number, number, number, number][] = [
      [0.25, 0.015625, 0.07421875, 0.0729591887, 0.095903125],
      [0.5, 0.125, 0.21875, 0.1845183269, 0.299975],
      [0.75, 0.421875, 0.50390625, 0.4639129168, 0.604159375],
      [1, 1, 1, 0.999618567, 0.9991],
    ]
    for (const [f, cube, aff, ep, ash] of table) {
      expect(partLoadFraction('affinity', f, 0)).toBeCloseTo(cube, 9)
      expect(partLoadFraction('affinity', f, 0.25)).toBeCloseTo(aff, 9)
      expect(partLoadFraction('energyplus_vav', f)).toBeCloseTo(ep, 9)
      expect(partLoadFraction('ashrae_90_1', f)).toBeCloseTo(ash, 9)
      expect(partLoadFraction(null, f)).toBe(f)
    }
    for (const c of [null, 'affinity', 'energyplus_vav', 'ashrae_90_1'] as const) expect(partLoadFraction(c, 0, 0.25)).toBe(0)
  })
  it('SFP = Δp/η: 600 Pa at 0.6 is 1.000 W per l/s (SFP3), 450 Pa at 0.5 is 0.900; EN 13779 categories at their edges', () => {
    expect(sfpFromPressure(600, 0.6)).toBeCloseTo(1, 12)
    expect(sfpFromPressure(450, 0.5)).toBeCloseTo(0.9, 12)
    expect(sfpCategory(1)).toBe('SFP3')
    expect([0.4, 0.5, 0.75, 1.25, 2, 3, 4.5, 4.6].map(sfpCategory)).toEqual(['SFP1', 'SFP1', 'SFP2', 'SFP3', 'SFP4', 'SFP5', 'SFP6', 'SFP7'])
  })
  it('CO₂: 3 people, 0.0052 l/s each, 1000/400 ppm need 26 l/s at full presence (0.8667 of 30), 13 at half; held at the least share', () => {
    const v: any = { demand_min_fraction: 0.2, demand_co2: { setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 } }
    const s = demandShare(v, 'x', { people: 3, presence: Float64Array.from([1, 0.5, 0, 2]) }, 0.03, 4)
    expect(s[0]).toBeCloseTo(26 / 30, 12)
    expect(s[1]).toBeCloseTo(13 / 30, 12)
    expect(s[2]).toBe(0.2)
    expect(s[3]).toBe(1)
  })
})

describe('Brief 134 (a): annual, a 30 W fan on demand (261 weekdays, 1 January a Monday)', () => {
  const kwh = (fan: object | null) => readEntryKwh(ok(setup({ fan })), 'fans', 'fan')
  it('proportional 58.725, cube 44.04375, affinity s 0.25 47.7140625, EnergyPlus quartic 46.3589594, ASHRAE 50.85878625 kWh', () => {
    expect(kwh(null)).toBeCloseTo(58.725, 6)
    expect(kwh({ pressure_pa: null, total_efficiency: null, part_load: 'affinity', static_fraction: 0 })).toBeCloseTo(44.04375, 6)
    expect(kwh({ pressure_pa: null, total_efficiency: null, part_load: 'affinity', static_fraction: 0.25 })).toBeCloseTo(47.7140625, 6)
    expect(kwh({ pressure_pa: null, total_efficiency: null, part_load: 'energyplus_vav', static_fraction: null })).toBeCloseTo(46.3589594, 6)
    expect(kwh({ pressure_pa: null, total_efficiency: null, part_load: 'ashrae_90_1', static_fraction: null })).toBeCloseTo(50.85878625, 6)
  })
  it('from pressure: 600 Pa at 0.6 gives the same as SFP 1 stated; the result names the method, curve and category', () => {
    const s = ok(setup({ sfp_w_per_l_s: null, fan: { pressure_pa: 600, total_efficiency: 0.6, part_load: 'affinity', static_fraction: 0 } }))
    expect(readEntryKwh(s, 'fans', 'fan')).toBeCloseTo(44.04375, 6)
    const f = s.fans[0]
    expect(f).toMatchObject({ id: 'fan', zone_id: 'west', sfp_from: 'pressure', sfp_category: 'SFP3', design_w: 30, flow: 'demand_occupancy', part_load: 'affinity', static_fraction: 0, hours_run: 261 * 10 })
    expect(f.mean_flow_share).toBeCloseTo(0.75, 12)
    expect(f.method).toContain('Δp/η')
    expect(f.method).toContain('cube law')
    // hourly power: half presence at 30 W × 0.125, full at 30 W (Monday 1 January, 09:00 and 14:00)
    const w = s.ungrouped.find((u) => u.end_use === 'fans')!.w
    expect(w[9]).toBeCloseTo(3.75, 12)
    expect(w[14]).toBeCloseTo(30, 12)
    expect(w[3]).toBe(0)
  })
  it('refusals by path: both SFP and pressure; pressure without efficiency; affinity without its static share', () => {
    expect(missing(setup({ fan: { pressure_pa: 600, total_efficiency: 0.6, part_load: null, static_fraction: null } }))).toContain('zones[0].ventilation[0].sfp_w_per_l_s')
    expect(missing(setup({ sfp_w_per_l_s: null, fan: { pressure_pa: 600, total_efficiency: null, part_load: null, static_fraction: null } }))).toContain('zones[0].ventilation[0].fan.total_efficiency')
    expect(missing(setup({ fan: { pressure_pa: null, total_efficiency: null, part_load: 'affinity', static_fraction: null } }))).toContain('zones[0].ventilation[0].fan.static_fraction')
    expect(missing(setup({ demand_co2: { setpoint_ppm: 400, outdoor_ppm: 400, l_s_per_person: 0.005 } }))).toContain('zones[0].ventilation[0].demand_co2.setpoint_ppm')
  })
  it('a curve on a constant-volume fan is listed, not used: design power every hour', () => {
    const s = ok(setup({ runs: 'continuous', demand_min_fraction: null, fan: { pressure_pa: null, total_efficiency: null, part_load: 'ashrae_90_1', static_fraction: null } }))
    expect(readEntryKwh(s, 'fans', 'fan')).toBeCloseTo(30 * H / 1000, 9)
    expect(s.not_modelled.map((n) => n.path)).toContain('zones[0].ventilation[0].fan.part_load')
    expect(s.fans[0].flow).toBe('constant')
  })
})

describe('Brief 134: the run\'s heat follows the same flow', () => {
  it('the CO₂ share is the ventilation conductance\'s share each hour (one calculation, demandShare)', () => {
    const d = setup({ demand_min_fraction: 0.2, demand_co2: { setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 } })
    const v = zoneVentilation(ModelDocument.parse(d), W.hours)[0][0]
    const h0 = v.h_w_per_k[3] / 0.2  // 03:00 Monday, nobody in: the least share
    expect(v.running[3]).toBe(0.2)
    expect(v.running[14]).toBeCloseTo(26 / 30, 12)
    expect(v.h_w_per_k[14] / h0).toBeCloseTo(26 / 30, 12)
    expect(v.running[9]).toBeCloseTo(13 / 30, 12)
  })
})

describe('Brief 134: backwards compatible', () => {
  it('an entry with none of the new fields gives exactly SFP × flow × running, every hour (today\'s formula)', () => {
    for (const vent of [{}, { runs: 'continuous', demand_min_fraction: null }, { runs: null, demand_min_fraction: null, control_schedule_ref: 'always_on' }, { demand_min_fraction: 0.3 }]) {
      const d = setup(vent)
      const v = zoneVentilation(ModelDocument.parse(d), W.hours)[0][0]
      const s = ok(d)
      const w = s.ungrouped.find((u) => u.end_use === 'fans')!.w
      for (let h = 0; h < H; h++) expect(w[h]).toBe(1 * v.flow_m3s * 1000 * v.running[h])
      expect(s.fans[0].method).toContain('stated')
    }
  })
  it('a document parsed without the new fields carries none of them (no default written)', () => {
    const p = ModelDocument.parse(setup())
    expect('fan' in p.zones[0].ventilation[0]).toBe(false)
    expect('demand_co2' in p.zones[0].ventilation[0]).toBe(false)
  })
})

describe('Brief 134 follow-up: one CO₂ balance per room, less the air it already gets', () => {
  const co2 = { setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 }
  const two = (more: object = {}) => {
    const d = setup({ demand_min_fraction: 0.1, demand_co2: co2 })
    // a second entry on the same balance: 1 l/s per m² of the 24 m² room (24 l/s); the pair's design is 54 l/s
    d.zones[0].ventilation.push({ ...d.zones[0].ventilation[0], id: 'fan_m2', flow_rate: 1, flow_rate_basis: 'per_m2', ...more })
    return d
  }
  it('two entries share the room\'s need (26 l/s at full presence), the same share each, not 26 l/s each', () => {
    const v = zoneVentilation(ModelDocument.parse(two()), W.hours)[0]
    const total = (h: number) => v.reduce((t, e) => t + e.flow_m3s * e.running[h], 0) * 1000
    expect(total(14)).toBeCloseTo(26, 9)  // Monday 14:00, everyone in
    expect(total(9)).toBeCloseTo(13, 9)
    for (const e of v) expect(e.running[14]).toBeCloseTo(26 / 54, 12)
    expect(total(3)).toBeCloseTo(0.1 * 54, 9)  // nobody in: each at its least share
  })
  it('entries on one balance must state the same CO₂ figures (refused by path)', () => {
    expect(() => zoneVentilation(ModelDocument.parse(two({ demand_co2: { ...co2, setpoint_ppm: 900 } })), W.hours)).toThrow(/ventilation\[1\]\.demand_co2/)
  })
  it('the air the room already gets is taken off: 9 l/s of leakage leaves 17 l/s of 30 at full presence; a constant extract counts too', () => {
    const d = setup({ demand_min_fraction: 0.1, demand_co2: co2 })
    const leak = new Float64Array(H).fill(0.009)
    expect(zoneVentilation(ModelDocument.parse(d), W.hours, [leak])[0][0].running[14]).toBeCloseTo(17 / 30, 12)
    d.zones[0].ventilation.unshift({ id: 'wc', kind: 'mev', enabled: true, flow_rate: 5, flow_rate_basis: 'constant', sfp_w_per_l_s: 0.5, recovery_sensible_pct: null, control_schedule_ref: 'always_on', runs: 'continuous', demand_min_fraction: null, legacy_v25: null })
    expect(zoneVentilation(ModelDocument.parse(d), W.hours, [leak])[0].find((e) => e.id === 'fan')!.running[14]).toBeCloseTo(12 / 30, 12)
  })
  it('the run counts its own leakage (ZoneResults.co2_air), and the fans see the same flow as the heat', () => {
    const { lib } = cooledRoomDocument()
    const d = setup({ kind: 'mvhr', recovery_sensible_pct: 0, demand_min_fraction: 0.1, demand_co2: co2 })
    d.system_groups = [
      { id: 'boiler', service: 'heating', zones: ['west', 'east'], enabled: true, share_pct: 100, source: 'gas', efficiency_metric: 0.9 },
      { id: 'chiller', service: 'cooling', zones: ['middle'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 3 },
    ]
    const doc = ModelDocument.parse(d)
    const res = runModel(doc, W, lib, { ...REFEREE_OPTIONS, ventilation: 'document' })
    const a = res.zones[0].co2_air!
    const inf = (d.zones[0].infiltration_ach * d.zones[0].area_m2 * d.zones[0].height_m) / 3600
    expect(a.leakage).toBe('counted')
    expect(a.m3s[14]).toBeCloseTo(inf, 12)
    expect(res.zones[1].co2_air).toBeUndefined()
    const s = runSystems(doc, res, W.hours)
    if (!s.ok) throw new Error(JSON.stringify(s.missing))
    const w = s.systems.ungrouped.find((u) => u.entry_id === 'fan')!.w
    expect(w[14]).toBeCloseTo(30 * (26 - inf * 1000) / 30, 9)  // SFP 1 W per l/s × the fan's own flow
    expect(s.systems.fans[0].method).toContain('air leakage and vents, from the run')
    const mech = res.zones[0].breakdown.filter((l) => l.term === 'mechanical_ventilation')
    expect(mech.length).toBe(1)
    void K
  })
})
