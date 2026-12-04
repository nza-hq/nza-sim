/**
 * Brief 135 (a) A3 and (c): the moisture balance in the run and in Systems.
 *
 * - Regression: a document with no `moisture` runs exactly as before (no moisture key, identical arrays), and adding a
 *   moisture balance to one room leaves every sensible number of every room bit-for-bit unchanged (no feedback).
 * - In the run: the room's balance closes in kg every hour; outdoor air from the run's own flows; MVHR moisture
 *   recovery only when stated; refusals by path.
 * - A3: latent cooling is served by the room's cooling system on its own line, its fuel = latent ÷ SEER (exact), and
 *   humidification by its heating systems.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ModelDocument } from '../../schema/model'
import { REFEREE_OPTIONS, runModel } from '../model'
import type { ModelResults } from '../results'
import { readBuildingLatentCoolingKwh, readZoneLatentCoolingKwh, readZoneMoisture } from '../results'
import { groupDrawsByEndUse, runSystems } from '../systems'
import { cooledRoomDocument } from './cooledRoom'
import { MOS, readMos } from './denver'

const W = readMos(fs.readFileSync(MOS))
const H = W.hours.count
const OPTS = { ...REFEREE_OPTIONS, internal_gains: 'profiles' as const, ventilation: 'document' as const }

function withPeople(): any {
  const { doc, lib } = cooledRoomDocument()
  const d: any = structuredClone(doc)
  d.profiles.push({ id: 'occ', kind: 'occupancy', density: { value: 0.1, basis: 'per_m2' }, occupancy_rate: 1, sensible_w_per_person: 75, radiant_fraction: 0.3, schedule: { weekday: Array.from({ length: 24 }, (_, h) => (h >= 8 && h < 18 ? 1 : 0)), saturday: Array(24).fill(0), sunday: Array(24).fill(0) } })
  for (const z of d.zones) z.profile_refs.occupancy = 'occ'
  d.zones[1].ventilation = [{ id: 'mvhr', kind: 'mvhr', enabled: true, flow_rate: 20, flow_rate_basis: 'constant', sfp_w_per_l_s: 1, recovery_sensible_pct: 80, control_schedule_ref: 'always_on', legacy_v25: null }]
  return { d, lib }
}

describe('Brief 135: the moisture balance in the run', () => {
  const { d, lib } = withPeople()
  const base = runModel(ModelDocument.parse(d), W, lib, OPTS)
  const m: any = structuredClone(d)
  m.zones[1].moisture = { people_activity: 'seated_very_light_work', dehumidify: { control: 'max_rh', max_rh_pct: 50 } }
  const withM = runModel(ModelDocument.parse(m), W, lib, OPTS)

  it('(c) no moisture: no moisture result; with it, every sensible number of every room is bit-for-bit unchanged', () => {
    for (const z of base.zones) expect(z.moisture).toBeUndefined()
    withM.zones.forEach((z, i) => {
      const b = base.zones[i]
      expect(Array.from(z.hourly.theta_air_c)).toEqual(Array.from(b.hourly.theta_air_c))
      expect(Array.from(z.hourly.heating_w)).toEqual(Array.from(b.hourly.heating_w))
      expect(Array.from(z.hourly.cooling_w)).toEqual(Array.from(b.hourly.cooling_w))
      expect(z.breakdown).toEqual(b.breakdown)
      expect(z.annual).toEqual(b.annual)
    })
    expect(withM.zones[0].moisture).toBeUndefined()
  })

  it('the balance closes every hour; its lines are outdoor air by path, people, dehumidification, condensed, storage', () => {
    const mo = readZoneMoisture(withM.zones[1])!
    expect(mo.closure_max_kg).toBeLessThan(1e-9)
    expect(mo.people!.latent_w_per_person).toBe(45)
    expect(mo.people!.source).toMatch(/ASHRAE/)
    expect(mo.capacitance_multiplier.source).toMatch(/EnergyPlus default/)
    expect(mo.balance.map((l) => l.term)).toEqual(['outdoor_air', 'outdoor_air', 'people', 'dehumidification', 'condensed_in_air', 'storage'])
    expect(mo.balance.filter((l) => l.term === 'outdoor_air').map((l) => l.path)).toEqual(['infiltration', 'mechanical_ventilation'])
    const sum = mo.balance.reduce((a, l) => a + l.kg, 0)
    expect(Math.abs(sum)).toBeLessThan(1e-6)
    expect(mo.annual.latent_cooling_kwh).toBeGreaterThan(0)
    expect(readZoneLatentCoolingKwh(withM.zones[1])).toBe(mo.annual.latent_cooling_kwh)
    expect(mo.method).toMatch(/EnergyPlus analytical solution/)
    // Held at 50 % RH (to rounding) in the hours it dehumidifies.
    let over = 0
    for (let h = 0; h < H; h++) if (mo.hourly.rh_pct[h] > 50.01) over++
    expect(over).toBe(0)
  })

  it('MVHR moisture recovery only when stated: an enthalpy wheel at 70 % brings less moisture in', () => {
    const e: any = structuredClone(m)
    e.zones[1].moisture.dehumidify = null
    const plain = readZoneMoisture(runModel(ModelDocument.parse(e), W, lib, OPTS).zones[1])!
    e.zones[1].ventilation[0].recovery_latent_pct = 70
    const wheel = readZoneMoisture(runModel(ModelDocument.parse(e), W, lib, OPTS).zones[1])!
    const vent = (x: typeof plain) => x.balance.find((l) => l.path === 'mechanical_ventilation')!.kg
    expect(Math.abs(vent(wheel))).toBeLessThan(Math.abs(vent(plain)))
  })

  it('refusals by path: no latent stated; both stated; an apparatus dew point; dehumidifying a room with no cooling', () => {
    const r = (f: (x: any) => void) => { const x: any = structuredClone(m); f(x); return () => runModel(ModelDocument.parse(x), W, lib, OPTS) }
    expect(r((x) => { x.zones[1].moisture.people_activity = null })).toThrow(/latent_w_per_person/)
    expect(r((x) => { x.profiles.find((p: any) => p.id === 'occ').latent_w_per_person = 50 })).toThrow(/keep one/)
    expect(r((x) => { x.zones[1].moisture.dehumidify = { control: 'adp', apparatus_dew_point_c: 10, bypass_factor: 0.1 } })).toThrow(/cooling_coil_supply_c/)
    expect(r((x) => { x.zones[0].moisture = { people_activity: 'seated_very_light_work', dehumidify: { control: 'max_rh', max_rh_pct: 60 } } })).toThrow(/zones\[0\]\.moisture\.dehumidify.*no cooling setpoint/)
    expect(r((x) => { x.zones[1].moisture.people_activity = 'juggling' })).toThrow(/unknown activity/)
  })
})

describe('Brief 135 A3: latent lines in Systems', () => {
  const { d } = withPeople()
  d.zones[1].moisture = { people_activity: 'seated_very_light_work', dehumidify: { control: 'max_rh', max_rh_pct: 50 } }
  d.zones[0].moisture = { people_activity: 'seated_very_light_work', humidify: { min_rh_pct: 30 } }
  d.system_groups = [
    { id: 'boiler', service: 'heating', zones: ['west', 'east'], enabled: true, share_pct: 100, source: 'gas', efficiency_metric: 0.9 },
    { id: 'chiller', service: 'cooling', zones: ['middle'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 3 },
  ]
  const flat = (v: number) => new Float64Array(H).fill(v)
  const lat = flat(348), hum = flat(100)
  const zone = (id: string, heat: number, cool: number, moisture: any) => ({ zone_id: id, hourly: { heating_w: flat(heat), cooling_w: flat(cool) }, annual: { heating_kwh: (heat * H) / 1000, cooling_kwh: (cool * H) / 1000 }, ...(moisture ? { moisture } : {}) })
  const mo = (l: Float64Array, h: Float64Array) => ({ hourly: { latent_cooling_w: l, humidification_w: h }, annual: { latent_cooling_kwh: (l[0] * H) / 1000, humidification_kwh: (h[0] * H) / 1000 } })
  const res = { zones: [zone('west', 1000, 0, mo(flat(0), hum)), zone('middle', 0, 800, mo(lat, flat(0))), zone('east', 500, 0, null)] } as unknown as ModelResults
  const ans = runSystems(ModelDocument.parse(d), res, W.hours)
  it('latent cooling ÷ SEER on its own line; humidification ÷ the heating efficiency; the sensible lines unchanged', () => {
    if (!ans.ok) throw new Error(JSON.stringify(ans.missing))
    const s = ans.systems
    const ch = s.groups.find((g) => g.id === 'chiller')!, bo = s.groups.find((g) => g.id === 'boiler')!
    expect(ch.served_kwh).toBeCloseTo((800 * H) / 1000, 9)
    expect(ch.latent_kwh).toBeCloseTo((348 * H) / 1000, 9)
    expect(Math.abs(ch.fuel_kwh / (((800 + 348) * H) / 1000 / 3) - 1)).toBeLessThan(1e-9)
    expect(bo.latent_kwh).toBeCloseTo((100 * H) / 1000, 9)
    expect(Math.abs(bo.fuel_kwh / (((1500 + 100) * H) / 1000 / 0.9) - 1)).toBeLessThan(1e-9)
    expect(s.zone_demand.find((z) => z.service === 'cooling_latent')!.kwh).toBeCloseTo(readBuildingLatentCoolingKwh(res), 9)
    expect(s.zone_demand.find((z) => z.service === 'humidification')!.zone_id).toBe('west')
  })
  it('review M6 (Rule 9): latent fuel on its own end-use lines, never in cooling / heating; the lines sum to the totals', () => {
    if (!ans.ok) throw new Error(JSON.stringify(ans.missing))
    const s = ans.systems
    const line = (u: string, f: string) => s.end_uses.find((l) => l.end_use === u && l.fuel === f)?.kwh ?? 0
    const rel = (a: number, b: number) => Math.abs(a / b - 1)
    expect(rel(line('cooling_latent', 'electricity'), (348 * H) / 1000 / 3)).toBeLessThan(1e-9)
    expect(rel(line('cooling', 'electricity'), (800 * H) / 1000 / 3)).toBeLessThan(1e-9)
    expect(rel(line('humidification', 'gas'), (100 * H) / 1000 / 0.9)).toBeLessThan(1e-9)
    expect(rel(line('heating', 'gas'), (1500 * H) / 1000 / 0.9)).toBeLessThan(1e-9)
    // Every group's fuel and every ungrouped draw is on exactly one line: the lines sum to each fuel's total and to the
    // groups' own meters.
    for (const [f, total] of Object.entries(s.by_fuel)) expect(Math.abs(s.end_uses.filter((l) => l.fuel === f).reduce((a, l) => a + l.kwh, 0) - total)).toBeLessThan(1e-6)
    const metered = s.groups.reduce((a, g) => a + g.fuel_kwh, 0) + s.ungrouped.reduce((a, u) => a + u.kwh, 0)
    expect(rel(s.end_uses.reduce((a, l) => a + l.kwh, 0), metered)).toBeLessThan(1e-9)
    const ch = s.groups.find((g) => g.id === 'chiller')!
    expect(rel(ch.latent_fuel_kwh!, (348 * H) / 1000 / 3)).toBeLessThan(1e-9)
    // The hourly split reads the same lines (Rule 11).
    const split = groupDrawsByEndUse(ch)
    expect(split.map((x) => x.end_use)).toEqual(['cooling', 'cooling_latent'])
    expect(rel(split[1].w.reduce((a, v) => a + v, 0) / 1000, line('cooling_latent', 'electricity'))).toBeLessThan(1e-9)
    expect(rel(split[0].w.reduce((a, v) => a + v, 0) / 1000, line('cooling', 'electricity'))).toBeLessThan(1e-9)
  })
})
