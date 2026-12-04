/**
 * Brief 137 (a): the daylight method against hand calculations (gates in docs/briefs/active/137_daylight-linked-lighting.md,
 * written before the code ran), the control equations against EnergyPlus's published ones, and the run's wiring: one
 * multiplier on electricity and heat, refusals by name, and a document without the new fields unchanged.
 * Numbers are written to docs/audit/137/handcalc.json for the referee report.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { glassBackReflectance, overcastIrcFraction, powerFraction, roomDaylight, skyComponent, verticalSkyFraction, type ResolvedControl } from '../daylight'
import { GainsError, zoneGains } from '../gains'
import { parseEpw } from '../epw'
import { REFEREE_OPTIONS, runModel } from '../model'
import { runSystems } from '../systems'
import { ModelDocument } from '../../schema/model'
import { CHICAGO_EPW, DL_SPEC, daylightBoxDocument } from './daylightBox'

const repo = (p: string) => new URL(`../../../../../${p}`, import.meta.url)
const W = await parseEpw(new Uint8Array(fs.readFileSync(CHICAGO_EPW)))
const S = DL_SPEC

/** Simpson's rule, an integrator independent of daylight.ts's Gauss–Legendre. */
function simpson(a: number, b: number, n: number, f: (x: number) => number) {
  const h = (b - a) / n
  let s = f(a) + f(b)
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(a + i * h)
  return (s * h) / 3
}
/** Uniform sky, closed form (Hopkinson): rectangle 0..w along the wall, 0..hz above the plane, at distance d. */
const ucf = (d: number, w: number, hz: number) => {
  const y = Math.sqrt(1 + (hz / d) ** 2)
  return (Math.atan(w / d) - Math.atan(w / d / y) / y) / (2 * Math.PI)
}

const hand: Record<string, unknown> = {}

describe('Brief 137 (a): hand calculations', () => {
  it('a1: the unobstructed vertical sky component of the CIE overcast sky is 39.6 % (BRE BR 209)', () => {
    const exact = (2 * ((Math.PI / 4 + 2 / 3) / 3)) / ((7 * Math.PI) / 9)
    const v = verticalSkyFraction(0)
    hand.a1 = { engine: v, closed_form: exact }
    expect(Math.abs(v * 100 - 39.6)).toBeLessThanOrEqual(0.2)
    expect(v).toBeCloseTo(exact, 6)
    expect(verticalSkyFraction(30)).toBeLessThan(v)
  })

  it('a2: uniform-sky sky component equals the closed form within 0.5 %', () => {
    const cases = [[2, 2.4, 1.6], [4.5, 2.4, 1.6], [1, 5, 2], [3, 0.5, 0.4]]
    hand.a2 = cases.map(([d, w, hz]) => {
      const e = skyComponent(d, 0, w, 0, hz, 0, 'uniform'), c = ucf(d, w, hz)
      expect(Math.abs(e / c - 1), `${d},${w},${hz}`).toBeLessThanOrEqual(0.005)
      return { d, w, hz, engine: e, closed_form: c }
    })
  })

  it('a3: CIE overcast sky component at the reference points equals the semi-analytic integral within 0.5 %', () => {
    const band = S.window.width_m, z0 = S.window.sill_m - S.working_plane_m, z1 = S.window.head_m - S.working_plane_m
    hand.a3 = S.reference_points.map((p: any) => {
      const d = p.depth_m
      // SC = 3/(7π) ∫∫ (z d / r⁴ + 2 z² d / r⁵) dx dz; the first term is π × the uniform closed form, the second's inner
      // integral is z³ / (3 a² (a² + z²)^{3/2}), a² = x² + d².
      const uni = 2 * (ucf(d, band / 2, z1) - ucf(d, band / 2, z0)) * Math.PI
      const g = (x: number, z: number) => { const a2 = x * x + d * d; return (z ** 3) / (3 * a2 * (a2 + z * z) ** 1.5) }
      const second = 2 * d * 2 * simpson(0, band / 2, 2000, (x) => g(x, z1) - g(x, z0))
      const ref = (3 / (7 * Math.PI)) * (uni + second)
      const e = skyComponent(d, -band / 2, band / 2, z0, z1, 0)
      expect(Math.abs(e / ref - 1), `depth ${d}`).toBeLessThanOrEqual(0.005)
      return { depth_m: d, engine_sc: e, semi_analytic_sc: ref, df_sky_pct_with_vt: 100 * S.window.vt * e }
    })
  })

  it('a4: overcast average internally reflected component against BRE\'s formula (C = 39, ground 0.1) within 3 %', () => {
    const { doc } = daylightBoxDocument('south', 'continuous')
    const d: any = structuredClone(doc)
    d.zones[0].daylight.ground_reflectance = 0.1
    const room = roomDaylight(ModelDocument.parse(d), 0)
    const ours = overcastIrcFraction(room)
    const bre = (room.tau * room.glass_m2 * (0.39 * room.rho_fw + 0.05 * room.rho_cw)) / room.a_one_minus_rho
    hand.a4 = { engine_irc: ours, bre_irc: bre, rho_fw: room.rho_fw, rho_cw: room.rho_cw, a_one_minus_rho: room.a_one_minus_rho, glass_back_reflectance: glassBackReflectance(S.window.vt) }
    expect(Math.abs(ours / bre - 1)).toBeLessThanOrEqual(0.03)
    // The worked daylight factor at each point (spec ground 0.2), for the referee report.
    const r2 = roomDaylight(daylightBoxDocument('south', 'continuous').doc, 0)
    hand.df_pct = r2.points.map((p) => ({ depth_m: p.depth_m, sky: 100 * r2.tau * p.sc, reflected: 100 * overcastIrcFraction(r2), total: 100 * (r2.tau * p.sc + overcastIrcFraction(r2)) }))
    fs.mkdirSync(repo('docs/audit/137'), { recursive: true })
    fs.writeFileSync(repo('docs/audit/137/handcalc.json'), JSON.stringify(hand, null, 1) + '\n')
  })
})

describe('Brief 137: control equations (EnergyPlus Eng. Ref. 7.80 to 7.82)', () => {
  const cont: ResolvedControl = { kind: 'continuous', min_power: 0.3, min_light: 0.2, steps: 1 }
  it('continuous: full power in the dark, min power above (1 − min light) of the setpoint, linear between', () => {
    expect(powerFraction(cont, 0, 500)).toBe(1)
    expect(powerFraction(cont, 450, 500)).toBe(0.3)       // f_L 0.1 < 0.2
    expect(powerFraction(cont, 800, 500)).toBe(0.3)
    expect(powerFraction(cont, 250, 500)).toBeCloseTo((0.5 + 0.5 * 0.3 - 0.2) / 0.8, 12)
    expect(powerFraction({ ...cont, kind: 'continuous_off' }, 450, 500)).toBe(0)
  })
  it('stepped and on-off', () => {
    const st: ResolvedControl = { kind: 'stepped', min_power: 0, min_light: 0, steps: 3 }
    expect(powerFraction(st, 500, 500)).toBe(0)
    expect(powerFraction(st, 400, 500)).toBeCloseTo(1 / 3, 12) // f_L 0.2
    expect(powerFraction(st, 200, 500)).toBeCloseTo(2 / 3, 12) // f_L 0.6: (int(1.8) + 1) / 3
    expect(powerFraction(st, 0, 500)).toBe(1)
    expect(powerFraction({ ...st, kind: 'on_off' }, 499, 500)).toBe(1)
    expect(powerFraction({ ...st, kind: 'on_off' }, 501, 500)).toBe(0)
  })
})

describe('Brief 137: wiring', () => {
  it('a document without the new fields gives exactly today\'s gains (no daylight geometry, no control)', () => {
    const a = daylightBoxDocument('south', null, { noDaylight: true }).doc
    const g = zoneGains(a, W.hours, W.header)[0]!.gains[0]
    expect(g.controls).toBeUndefined()
    // 10 W/m² × 36 m² × lit hours (weekdays 08–18).
    let lit = 0
    for (let h = 0; h < W.hours.count; h++) lit += g.electric_w![h]
    expect(lit).toBeCloseTo(360 * 10 * 261, 6)
  })

  it('daylight geometry stated but no control: lighting unchanged, the geometry listed as not used', () => {
    const { doc, lib } = daylightBoxDocument('south', null)
    const g = zoneGains(doc, W.hours, W.header)[0]!.gains[0]
    expect(g.controls).toBeUndefined()
    const r = runSystems(doc, runModel(doc, W, lib, { ...REFEREE_OPTIONS, internal_gains: 'profiles', ventilation: 'document' }), W.hours, null, W.header)
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    expect(r.systems.not_modelled.map((n) => n.path)).toContain('zones[0].daylight')
  })

  it('one multiplier: the heat gain and the electricity are dimmed alike, and Systems meters the dimmed lighting with the saving as its own line', () => {
    const { doc, lib } = daylightBoxDocument('south', 'continuous', { fo: 0.9 })
    const g = zoneGains(doc, W.hours, W.header)[0]!.gains[0]
    const c = g.controls!
    expect(c.label).toMatch(/^daylight dimming, split-flux/)
    for (let h = 0; h < W.hours.count; h++) {
      expect(g.electric_w![h]).toBeCloseTo(c.undimmed_electric_w[h] * c.daylight_multiplier![h] * 0.9, 9)
      expect(g.w[h]).toBe(g.electric_w![h])  // gain fraction 1
    }
    const res = runModel(doc, W, lib, { ...REFEREE_OPTIONS, internal_gains: 'profiles', ventilation: 'document' })
    const r = runSystems(doc, res, W.hours, null, W.header)
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    const line = r.systems.end_uses.find((l) => l.end_use === 'lighting')!
    const lc = r.systems.lighting_controls[0]
    expect(line.kwh).toBeCloseTo(lc.kwh, 6)
    expect(lc.undimmed_kwh - lc.daylight_saving_kwh - lc.occupancy_saving_kwh).toBeCloseTo(lc.kwh, 6)
    expect(lc.daylight_saving_kwh).toBeGreaterThan(0)
    // The run's lighting gain line is the dimmed one (the heat balance sees the same fraction).
    const bal = res.zones[0].breakdown.find((l: any) => l.term === 'lighting_gains')!
    expect(bal.kwh).toBeCloseTo(lc.kwh, 3)
  })

  it('refusals by name: no weather location, no daylight geometry, the legacy daylight factor, F_O on a profile following people', () => {
    const { doc } = daylightBoxDocument('south', 'continuous')
    expect(() => zoneGains(doc, W.hours)).toThrow(/weather: daylight dimming needs the weather file's location/)
    const d1: any = structuredClone(doc); delete d1.zones[0].daylight
    expect(() => zoneGains(ModelDocument.parse(d1), W.hours, W.header)).toThrow(/zones\[0\]\.daylight: required/)
    const d2: any = structuredClone(doc); Object.assign(d2.profiles[0], { relationship_to_occupancy: 'proportional_with_spill', daylight_factor: 0.6 })
    d2.profiles.push({ id: 'occ', kind: 'occupancy', occupancy_rate: 1, density: { value: 0.1, basis: 'per_m2' }, sensible_w_per_person: 70, radiant_fraction: 0.3, schedule: d2.profiles[0].schedule })
    d2.zones[0].profile_refs.occupancy = 'occ'
    expect(() => zoneGains(ModelDocument.parse(d2), W.hours, W.header)).toThrow(GainsError)
    expect(() => zoneGains(ModelDocument.parse(d2), W.hours, W.header)).toThrow(/daylight_factor/)
    const d3: any = structuredClone(d2); d3.profiles[0].relationship_to_occupancy = 'proportional'; d3.system_groups[0].occupancy_factor_fo = 0.8
    expect(() => zoneGains(ModelDocument.parse(d3), W.hours, W.header)).toThrow(/F_O/)
    const d4: any = structuredClone(doc); d4.system_groups[0].daylight_control.min_power_fraction = null
    expect(() => zoneGains(ModelDocument.parse(d4), W.hours, W.header)).toThrow(/min_power_fraction: required/)
    // Ventilation reads presence only: controls are not applied and nothing is refused.
    expect(zoneGains(doc, W.hours, null)[0]!.gains[0].controls).toBeUndefined()
  })

  it('a heating system cannot carry lighting controls (schema)', () => {
    const { doc } = daylightBoxDocument('south', null)
    const d: any = structuredClone(doc)
    d.system_groups.push({ id: 'h', service: 'heating', zones: ['room'], enabled: true, share_pct: 100, source: 'gas', efficiency_metric: 0.9, occupancy_factor_fo: 0.8 })
    expect(ModelDocument.safeParse(d).success).toBe(false)
  })
})
