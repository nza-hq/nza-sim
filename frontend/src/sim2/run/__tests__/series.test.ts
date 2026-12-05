/**
 * Brief 127 P1: the explorer's catalogue is the run's own hourly arrays (Rule 11), never a second calculation. Each
 * series sums or matches back to the figure the summary already shows.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildDocument } from '../../geometry/toDocument'
import { upgradePlan } from '../../geometry/plan'
import { MOS, readMos } from '../../../thermal/engine/__tests__/denver'
import { simulate } from '../seam'
import { presets, weekOf } from '../Explore'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const W = readMos(readFileSync(MOS))
const WEATHER = { weather: W, file_name: 'denver.mos', station: 'Denver', sha256: W.sha256, source: 'local' as const }
const plan = JSON.parse(readFileSync(repo('docs/examples/community_centre.plan.json'), 'utf8'))
const built = buildDocument(upgradePlan(plan.plan))
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const sum = (a: ArrayLike<number>) => { let t = 0; for (let i = 0; i < a.length; i++) t += a[i]!; return t }

describe('series catalogue (Brief 127)', () => {
  const r = simulate(structuredClone(built.doc), { weather: WEATHER, series: true })
  if (!r.ok) throw new Error(JSON.stringify(r.missing))
  const s = r.summary, set = s.series!
  const get = (id: string) => { const x = set.series.find((q) => q.id === id); if (!x) throw new Error(`no ${id}`); return x }

  it('only when asked for', () => {
    const plain = simulate(structuredClone(built.doc), { weather: WEATHER })
    if (!plain.ok) throw new Error('run')
    expect(plain.summary.series).toBeNull()
    expect(set.hours).toBe(8760)
    expect(new Set(set.series.map((x) => x.id)).size).toBe(set.series.length)
    for (const x of set.series) expect(x.values).toHaveLength(8760)
  })
  it('rooms: heating and cooling sum to each zone\'s annual figure; temperatures are the run\'s own', () => {
    s.zones.forEach((z, i) => {
      expect(sum(get(`room.${z.id}.heating`).values)).toBeCloseTo(z.heating_kwh, 0)
      expect(sum(get(`room.${z.id}.cooling`).values)).toBeCloseTo(z.cooling_kwh, 0)
      const air = get(`room.${z.id}.air`).values, res = r.results.zones[i]!.hourly.theta_air_c
      for (let h = 0; h < 8760; h += 97) expect(air[h]).toBeCloseTo(res[h]!, 3)
    })
    expect(sum(get('building.heating').values)).toBeCloseTo(s.building.heating_kwh, 0)
  })
  it('energy: each fuel and end use sums to Energy used; each system to its own fuel kWh', () => {
    if (!s.energy?.ok) throw new Error('no energy')
    for (const f of s.energy.by_fuel) expect(sum(get(`building.fuel.${f.fuel}`).values)).toBeCloseTo(f.kwh, 0)
    for (const l of s.energy.end_uses) expect(sum(get(`building.end_use.${l.end_use}.${l.fuel}`).values)).toBeCloseTo(l.kwh, 0)
    for (const g of s.energy.systems) if (g.fuel_kwh > 0) expect(sum(get(`system.${g.id}.fuel`).values)).toBeCloseTo(g.fuel_kwh, 0)
    for (const p of s.plants) expect(sum(get(`system.${p.id}.given`).values)).toBeCloseTo(p.delivered_kwh, 0)
  })
  it('weather is the file the run used; the calendar starts on a Monday as the engine counts', () => {
    const t = get('weather.dry_bulb').values
    for (let h = 0; h < 8760; h += 113) expect(t[h]).toBeCloseTo(W.hours.dry_bulb[h]!, 4)
    expect(set.day_of_week[0]).toBe(0)
    expect(set.day_of_week[24 * 5]).toBe(5)
    expect(set.hour[25]).toBe(1)
  })
})

/**
 * Results views (5 Dec 2026): the new capabilities' hourly arrays reach the explorer as they are. A heat pump curve
 * (Brief 130), a room's moisture balance (135) and PV (131) on the extended school, inputs as
 * scripts/capabilities_everything_on.mts states them (illustrative).
 */
describe('series catalogue: new capabilities (results views)', () => {
  const school = buildDocument(upgradePlan(JSON.parse(readFileSync(repo('docs/examples/extended_school.plan.json'), 'utf8')).plan))
  if (!school.ok) throw new Error(JSON.stringify(school.issues))
  const d: any = structuredClone(school.doc)
  const y3 = d.system_groups.find((g: any) => g.id === 'heating_y3')
  y3.source = 'ambient_air'; y3.design_flow_c = 20; y3.capacity_kw = null
  y3.performance = { kind: 'heat_pump', points: [[-7, 20, 22, 2.4], [2, 20, 25, 3.0], [7, 20, 28, 3.6], [12, 20, 30, 4.2]].map(([sc, fc, k, cop]) => ({ source_c: sc, flow_c: fc, cop, capacity_kw: k })), library: null, flow_curve: null, source_c: null, delivers_to: 'air', min_modulation_ratio: 0.25, cd: null }
  d.zones.find((z: any) => z.id === 'z14').moisture = { people_activity: 'seated_very_light_work', sources: [], capacitance_multiplier: null, dehumidify: { control: 'max_rh', max_rh_pct: 60 }, humidify: { min_rh_pct: 30 }, cooling_coil_supply_c: 13 }
  d.energy = { pv: { arrays: [{ id: 'roof', label: 'South roof', dc_kwp: 20, tilt_deg: 30, azimuth_deg: 180, module_type: 'standard', mounting: 'roof_mount', system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1, default_from: 'PVWatts v5 defaults' }] } }
  const r = simulate(d, { weather: WEATHER, series: true })
  if (!r.ok) throw new Error(JSON.stringify(r.missing))
  const s = r.summary, set = s.series!
  const get = (id: string) => { const x = set.series.find((q) => q.id === id); if (!x) throw new Error(`no ${id}: ${set.series.map((q) => q.id).join(', ')}`); return x }

  it('a curve system: every hour it gives heat has a COP from its curve; its heat and electricity give its seasonal COP', () => {
    const cop = get('system.heating_y3.cop'), heat = get('system.heating_y3.given').values, elec = get('system.heating_y3.fuel').values
    expect(cop.unit).toBe('COP')
    for (let h = 0; h < 8760; h++) if (heat[h]! > 0.001) { expect(Number.isFinite(cop.values[h]!)).toBe(true); expect(cop.values[h]!).toBeGreaterThan(1) }
    if (!s.energy?.ok) throw new Error('no energy')
    const c = s.energy.curves.find((x) => x.id === 'heating_y3')!
    // Its electricity also makes the latent heat it gives a room that humidifies (#99), so that heat counts in its seasonal COP.
    const g = s.energy.systems.find((x) => x.id === 'heating_y3')!
    expect(sum(heat)).toBeCloseTo(g.served_kwh, 0)
    expect(sum(elec)).toBeCloseTo(g.fuel_kwh, 0)
    expect((sum(heat) + (g.latent_kwh ?? 0)) / sum(elec)).toBeCloseTo(c.seasonal!, 2)
  })
  it('a room with a moisture balance: its humidity stays inside its limits, and drying and humidifying sum to its year', () => {
    const rh = get('room.z14.rh').values, z = s.zones.find((x) => x.id === 'z14')!
    for (let h = 0; h < 8760; h++) { expect(rh[h]!).toBeGreaterThan(29.9); expect(rh[h]!).toBeLessThan(60.1) }
    expect(sum(get('room.z14.humidify').values)).toBeCloseTo(z.moisture!.humidification_kwh, 0)
  })
  it('"See the impact of…" offers the curve, the room and PV sets, each naming only datasets the run holds', () => {
    const ps = presets(set, 'z14'), ids = new Set(set.series.map((x) => x.id))
    for (const p of ps) for (const id of p.ids) expect(ids.has(id)).toBe(true)
    const keys = ps.map((p) => p.key)
    expect(keys).toEqual(expect.arrayContaining(['curve-heating_y3', 'curve-out-heating_y3', 'rh-z14', 'pv', 'demand']))
    expect(ps.find((p) => p.key === 'curve-heating_y3')!.ids).toEqual(['weather.dry_bulb', 'system.heating_y3.given', 'system.heating_y3.fuel', 'system.heating_y3.cop'])
    const t = get('weather.dry_bulb').values, mean = (d: number) => { let m = 0; for (let h = d * 24; h < (d + 7) * 24; h++) m += t[h]!; return m / 168 }
    expect(mean(weekOf(set, false))).toBeLessThan(mean(weekOf(set, true)))
  })
  it('PV: generated = used in the building + exported, each hour and over the year', () => {
    const g = get('building.pv.generated').values, u = get('building.pv.self').values, x = get('building.pv.export').values
    for (let h = 0; h < 8760; h += 7) expect(g[h]!).toBeCloseTo(u[h]! + x[h]!, 3)
    if (!s.energy?.ok || !s.energy.accounts.pv?.ok) throw new Error('no pv')
    expect(sum(g)).toBeCloseTo(s.energy.accounts.pv.ac_kwh, 0)
  })
})
