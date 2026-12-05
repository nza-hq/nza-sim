/**
 * Integration of the ten capability briefs (130–139), 4 Dec 2026: the joins the separate branches could not see.
 *
 * G1 (Briefs 131 × 132 × 135, Rule 9): every end-use line reaches the hourly lines that carbon, cost and the peaks read
 *    (accounts.ts hourlyEndUseLines): a gas store loss, an electric pipe loss and latent lines each appear, their carbon
 *    lines' kWh equal the end-use lines', carbon over end uses equals carbon over fuels, and the peak's lines sum to it.
 * G2 (Briefs 130 × 132 × 135): a heat pump or chiller with a performance curve makes its pipework losses, its latent
 *    cooling (drying) and its humidification at each hour's COP (EER), once: finite, equal to the hand calculation for
 *    a flat curve (COP 3, EER 4), and with a real part-load curve the lines sum to one curve run over the whole output.
 * Hand calculations: a flat curve has the same COP every hour, so each line's fuel is its heat ÷ that COP.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ModelDocument } from '../../schema/model'
import type { ModelResults } from '../results'
import { readEndUseKwh, readSeasonalCop, runSystems } from '../systems'
import { hourlyEndUseLines, runEnergyAccounts } from '../accounts'
import { curveFuel, resolveCurve } from '../plantCurves'
import { cooledRoomDocument } from './cooledRoom'
import { MOS, readMos } from './denver'

const W = readMos(fs.readFileSync(MOS))
const H = W.hours.count
const flat = (v: number) => new Float64Array(H).fill(v)
const kwh = (w: number) => (w * H) / 1000

/** A flat heat pump table (COP and output the same at every source and flow temperature), as Brief 130's tests state one. */
const flatHp = (cop: number, kw: number) => ({ kind: 'heat_pump', points: [-30, 50].flatMap((x) => [20, 80].map((f) => ({ source_c: x, flow_c: f, cop, capacity_kw: kw }))), library: null, flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: 1e-9, cd: null })
const flatChiller = (eer: number, kw: number) => ({ kind: 'chiller', points: [{ outdoor_c: -30, eer, capacity_kw: kw }, { outdoor_c: 50, eer, capacity_kw: kw }], delivers_to: 'air', min_modulation_ratio: 1e-9, cd: null })
/** Test fixture (Brief 130's): an air-to-water heat pump, W35 and W55 at A−7 … A12, output scaled to the test room. */
const TABLE = [
  { source_c: -7, flow_c: 35, capacity_kw: 0.6, cop: 2.6 }, { source_c: 2, flow_c: 35, capacity_kw: 0.7, cop: 3.3 },
  { source_c: 7, flow_c: 35, capacity_kw: 0.8, cop: 4.4 }, { source_c: 12, flow_c: 35, capacity_kw: 0.86, cop: 5.0 },
  { source_c: -7, flow_c: 55, capacity_kw: 0.52, cop: 1.8 }, { source_c: 2, flow_c: 55, capacity_kw: 0.62, cop: 2.3 },
  { source_c: 7, flow_c: 55, capacity_kw: 0.72, cop: 2.9 }, { source_c: 12, flow_c: 55, capacity_kw: 0.78, cop: 3.4 },
]

function baseDoc() {
  const d: any = structuredClone(cooledRoomDocument().doc)
  d.services.dhw = { storage_setpoint_c: 60, tap_outlet_temp_c: 40, cold_supply_temp_c: 10, load_shape: 'flat', circulation_pump_w: 0 }
  d.profiles.push({ id: 'occ', kind: 'occupancy', density: { value: 0, basis: 'per_m2' }, occupancy_rate: 1, sensible_w_per_person: 75, radiant_fraction: 0.3, schedule: { weekday: Array(24).fill(1), saturday: Array(24).fill(1), sunday: Array(24).fill(1) }, dhw: { basis: 'per_m2', litres_per_day: 2 } })
  for (const z of d.zones) z.profile_refs.occupancy = 'occ'
  return d
}
const ids = (d: any) => d.zones.map((z: any) => z.id)
/** One loss entry as the run gives it (results.distribution), flat. */
const loss = (group_id: string, kind: 'store' | 'pipe', end_use: string, w: number) => ({
  group_id, kind, id: kind === 'store' ? group_id : 'run', label: null, end_use, zone_id: 'west', location: 'zone', water_c: 60, coefficient_w_per_k: 1, w_per_m_k: null, length_m: null,
  hours_hot: H, heat_w: flat(w), kwh: kwh(w), into_room_kwh: kwh(w), useful_kwh: 0, method: 'stated for the test', default_from: null,
})
/** A zone's moisture result as the run gives it (results.zones[].moisture), flat. */
const moist = (latent: number, humid: number) => ({
  method: 'test', people: null, capacitance_multiplier: { value: 1, source: 'test' }, cooling_coil: null, dehumidify: null, humidify: null,
  hourly: { w_kg_per_kg: flat(0.008), rh_pct: flat(50), latent_cooling_w: flat(latent), humidification_w: flat(humid) },
  annual: { latent_cooling_kwh: kwh(latent), humidification_kwh: kwh(humid), hours_rh_above_70: 0, hours_rh_below_30: 0, hours_rh_above_70_in_use: 0, hours_rh_below_30_in_use: 0, rh_pct: { min: 50, mean: 50, max: 50 } },
  balance: [], closure_max_kg: 0, assumes: [],
})
/** Results with each zone heated `heat` W and cooled `cool` W every hour (the systems engine reads only these). */
const results = (d: any, heat: number, cool: number, dist: any[], m: ((zi: number) => any) | null = null): ModelResults => ({
  zones: d.zones.map((z: any, zi: number) => ({ zone_id: z.id, hourly: { heating_w: flat(heat), cooling_w: flat(cool) }, annual: { heating_kwh: kwh(heat), cooling_kwh: kwh(cool) }, ...(m && m(zi) ? { moisture: m(zi) } : {}) })),
  plants: [], distribution: dist,
}) as unknown as ModelResults
const run = (d: any, r: ModelResults) => {
  const a = runSystems(ModelDocument.parse(d), r, W.hours)
  if (!a.ok) throw new Error(JSON.stringify(a.missing))
  return a.systems
}

describe('Integration G1: every end-use line reaches carbon, cost and the peaks (Rule 9)', () => {
  const carbon = { source: 'test factors', kg_per_kwh: { electricity: 0.2, gas: 0.18 } }
  const cost = { source: 'test tariff (illustrative)', tariffs: { electricity: { unit_p_per_kwh: 25, standing_p_per_day: 50 }, gas: { unit_p_per_kwh: 6, standing_p_per_day: 30 } } }
  function everything() {
    const d = baseDoc()
    d.system_groups = [
      { id: 'hp', service: 'heating', zones: ids(d), enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: 3 },
      { id: 'ac', service: 'cooling', zones: ids(d), enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 4 },
      { id: 'hw', service: 'dhw', zones: ids(d), enabled: true, share_pct: 100, source: 'gas', efficiency_metric: 0.9 },
    ]
    const r = results(d, 100, 60, [loss('hw', 'store', 'dhw_storage_loss', 50), loss('hp', 'pipe', 'heating_distribution_loss', 30)], (zi) => (zi === 0 ? moist(40, 20) : null))
    return { d, s: run(d, r) }
  }
  it('a gas store loss, an electric pipe loss and latent lines: each its own hourly line, summing to its end-use line', () => {
    const { s } = everything()
    const lines = hourlyEndUseLines(s)
    for (const e of s.end_uses.filter((l) => l.kwh > 0)) {
      const l = lines.find((x) => x.end_use === e.end_use && x.fuel === e.fuel)
      expect(l, `${e.end_use}|${e.fuel}`).toBeTruthy()
      expect(l!.w.reduce((a, v) => a + v, 0) / 1000).toBeCloseTo(e.kwh, 6)
    }
    expect(lines.map((l) => `${l.end_use}|${l.fuel}`)).toEqual(expect.arrayContaining(['dhw_storage_loss|gas', 'heating_distribution_loss|electricity', 'cooling_latent|electricity', 'humidification|electricity']))
    expect(readEndUseKwh(s, 'dhw_storage_loss')).toBeCloseTo(kwh(50) / 0.9, 6)
    expect(readEndUseKwh(s, 'heating_distribution_loss')).toBeCloseTo(kwh(30) / 3, 6)
  })
  it('carbon and cost: each line\'s kWh is its end-use line\'s; over end uses = over fuels = Σ by_fuel × factor', () => {
    const { d, s } = everything()
    const a = runEnergyAccounts({ carbon, cost } as any, s, W, {} as any)
    if (!a.carbon?.ok || !a.cost?.ok) throw new Error(JSON.stringify(a))
    const c = a.carbon.value, k = a.cost.value
    for (const e of s.end_uses.filter((l) => l.kwh > 0)) {
      expect(c.lines.find((l) => l.end_use === e.end_use && l.fuel === e.fuel)!.kwh).toBeCloseTo(e.kwh, 6)
      expect(k.lines.find((l) => l.end_use === e.end_use && l.fuel === e.fuel)!.kwh).toBeCloseTo(e.kwh, 6)
    }
    const overEndUses = c.lines.reduce((x, l) => x + l.kg, 0)
    const overFuels = c.by_fuel.reduce((x, f) => x + f.kg, 0)
    expect(overEndUses).toBeCloseTo(overFuels, 6)
    expect(overEndUses).toBeCloseTo(s.by_fuel.electricity * 0.2 + s.by_fuel.gas * 0.18, 6)
    expect(c.total_kg).toBeCloseTo(overEndUses, 6)
  })
  it('the peaks: each peak hour\'s end-use lines sum to the peak (electricity and gas)', () => {
    const { s } = everything()
    const a = runEnergyAccounts(undefined, s, W, {} as any)
    for (const p of [a.peaks.electricity!, a.peaks.gas!]) {
      expect(p.year.lines.reduce((x, l) => x + l.kw, 0)).toBeCloseTo(p.year.kw, 9)
    }
    expect(a.peaks.gas!.year.lines.map((l) => l.what)).toContain('dhw_storage_loss')
    expect(a.peaks.electricity!.year.lines.map((l) => l.what)).toEqual(expect.arrayContaining(['heating_distribution_loss', 'cooling_latent', 'humidification']))
    // Each hour's electricity: the lines sum to the systems engine's own electricity_w.
    const e = hourlyEndUseLines(s).filter((l) => l.fuel === 'electricity')
    for (const h of [0, 1234, H - 1]) expect(e.reduce((x, l) => x + l.w[h], 0)).toBeCloseTo(s.electricity_w[h], 9)
  })
})

describe('Integration G2: a curve system makes its pipe losses and latent heat at each hour\'s COP (EER), once', () => {
  it('flat heat pump (COP 3) with a heating pipe loss and humidification: finite, heat ÷ 3 on each line', () => {
    const d = baseDoc()
    d.system_groups = [
      { id: 'hp', service: 'heating', zones: ids(d), enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: 2.5, design_flow_c: 45, performance: flatHp(3, 100) },
      { id: 'hw', service: 'dhw', zones: ids(d), enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 1 },
    ]
    const s = run(d, results(d, 100, 0, [loss('hp', 'pipe', 'heating_distribution_loss', 30)], (zi) => (zi === 0 ? moist(0, 50) : null)))
    const Z = d.zones.length
    for (const l of s.end_uses) expect(Number.isFinite(l.kwh)).toBe(true)
    expect(readEndUseKwh(s, 'heating')).toBeCloseTo(kwh(100 * Z) / 3, 6)
    expect(readEndUseKwh(s, 'humidification')).toBeCloseTo(kwh(50) / 3, 6)
    expect(readEndUseKwh(s, 'heating_distribution_loss')).toBeCloseTo(kwh(30) / 3, 6)
    const l = s.losses[0]
    expect(l.efficiency).toBeCloseTo(3, 9)
    expect(l.method).toMatch(/performance curve/)
    // The stated SCOP 2.5 is not used, and says so.
    expect(s.not_modelled.some((n) => n.path === 'system_groups[0].efficiency_metric')).toBe(true)
    expect(readSeasonalCop(s, 'hp')).toBeCloseTo(3, 9)
    expect(s.curves[0].assumes.join(' ')).toMatch(/pipework losses/)
  })
  it('flat chiller (EER 4) with a dehumidified room: drying ÷ 4 on its own line, no double count', () => {
    const d = baseDoc()
    d.system_groups = [{ id: 'ac', service: 'cooling', zones: ids(d), enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: null, performance: flatChiller(4, 100) }]
    d.services.dhw = { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null }
    for (const z of d.zones) z.profile_refs.occupancy = null
    const s = run(d, results(d, 0, 100, [], (zi) => (zi === 1 ? moist(40, 0) : null)))
    const Z = d.zones.length
    expect(readEndUseKwh(s, 'cooling')).toBeCloseTo(kwh(100 * Z) / 4, 6)
    expect(readEndUseKwh(s, 'cooling_latent')).toBeCloseTo(kwh(40) / 4, 6)
    const g = s.groups[0]
    expect(g.fuel_kwh).toBeCloseTo(kwh(100 * Z + 40) / 4, 6)
    expect(readSeasonalCop(s, 'ac')).toBeCloseTo(4, 9)
  })
  it('a real part-load curve: the heating, humidification and pipe-loss lines sum to one curve run over the whole output', () => {
    const d = baseDoc()
    const perf = { kind: 'heat_pump', points: TABLE, library: null, flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: 0.3, cd: null }
    d.system_groups = [
      { id: 'hp', service: 'heating', zones: ids(d), enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: null, design_flow_c: 45, performance: perf },
      { id: 'hw', service: 'dhw', zones: ids(d), enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 1 },
    ]
    const doc = ModelDocument.parse(d)
    const s = run(d, results(d, 80, 0, [loss('hp', 'pipe', 'heating_distribution_loss', 25)], (zi) => (zi === 0 ? moist(0, 30) : null)))
    const c = resolveCurve(doc, 0, W.hours)
    if (!c.ok) throw new Error('curve')
    const whole = curveFuel(c.curve, flat(80 * d.zones.length + 30 + 25))
    const want = whole.fuel_w.reduce((a, v) => a + v, 0) / 1000
    const got = readEndUseKwh(s, 'heating') + readEndUseKwh(s, 'humidification') + readEndUseKwh(s, 'heating_distribution_loss')
    expect(Number.isFinite(got)).toBe(true)
    expect(got).toBeCloseTo(want, 6)
    // Each line its share of each hour's fuel: the same COP for every part of an hour's output.
    const share = (w: number) => (want * w) / (80 * d.zones.length + 30 + 25)
    expect(readEndUseKwh(s, 'humidification')).toBeCloseTo(share(30), 6)
    expect(readEndUseKwh(s, 'heating_distribution_loss')).toBeCloseTo(share(25), 6)
  })
})

describe('Integration G3: where one capability does not read another, the result says so (labelled, not silent)', () => {
  it('PV with obstructions stated: the arrays are not shaded by them, listed in the PV result', () => {
    const d = baseDoc()
    d.system_groups = [{ id: 'hp', service: 'heating', zones: ids(d), enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: 3 }]
    d.services.dhw = { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null }
    for (const z of d.zones) z.profile_refs.occupancy = null
    const s = run(d, results(d, 100, 0, []))
    const arr = { id: 's1', tilt_deg: 35, azimuth_deg: 180, dc_kwp: 10, module_type: 'standard', mounting: 'open_rack', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1 }
    const solar = { albedo: 0.2, sun_day: 'actual', solar_time: 'apparent', sky: 'perez' } as const
    const a = runEnergyAccounts({ pv: { arrays: [arr] } } as any, s, W, solar, true)
    const b = runEnergyAccounts({ pv: { arrays: [arr] } } as any, s, W, solar, false)
    if (!a.pv?.ok || !b.pv?.ok) throw new Error('pv')
    expect(a.pv.value.not_modelled.join(' ')).toMatch(/obstructions/)
    expect(b.pv.value.not_modelled.join(' ')).not.toMatch(/obstructions/)
    expect(a.pv.value.ac_kwh).toBe(b.pv.value.ac_kwh)
  })
  it('daylight with obstructions stated: the daylight keeps its stated obstruction angle, and says the neighbours are not read', () => {
    const d = baseDoc()
    d.system_groups = [{ id: 'hp', service: 'heating', zones: ids(d), enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: 3 }]
    d.services.dhw = { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null }
    for (const z of d.zones) z.profile_refs.occupancy = null
    d.zones[0].daylight = { window_surface_ids: [`${d.zones[0].id}_window`], depth_m: 6, sill_m: 0.9, head_m: 2.4, working_plane_m: 0.8, obstruction_deg: 10, reflectance: { floor: 0.2, walls: 0.5, ceiling: 0.7 }, ground_reflectance: 0.2, visible_transmittance: { stated: 0.7 }, maintenance_factor: 0.9, reference_points: [{ depth_m: 3, fraction: 1 }] }
    d.obstructions = { self_shading: false, blocks: [{ id: 'n', footprint: [[0, 20], [10, 20], [10, 30]], bottom_m: 0, top_m: 12 }], trees: [] }
    const s = run(d, results(d, 100, 0, []))
    expect(s.not_modelled.find((n) => n.path === 'zones[0].daylight.obstruction_deg')?.what).toMatch(/10°/)
    delete d.obstructions
    expect(run(d, results(d, 100, 0, [])).not_modelled.some((n) => n.path === 'zones[0].daylight.obstruction_deg')).toBe(false)
  })
})
