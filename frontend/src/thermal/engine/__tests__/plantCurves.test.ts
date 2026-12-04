/**
 * Brief 130 referee (a): heat pump and chiller curves against hand calculations from the published method.
 *
 * - BS EN 14825 bin method (the Average heating season, Regulation (EU) 813/2013 Annex III Table 5, 4,910 h), written
 *   here as the standard words it, independently of plantCurves.ts, against the engine's curve on a synthetic year with
 *   one hour per bin-hour at Tj and that bin's load. Gate (brief, fixed before any result): SCOP_on within 0.5 %.
 * - Hourly spot checks worked by hand: inside the table, below the minimum modulation, outside the table; the library
 *   curve; weather compensation. Gate: 1e-9.
 * - Cooling: the EN 14825 fixed-capacity cooling method (reference cooling season, 2,602 h, EER anchors at 20/25/30/35
 *   °C interpolated between them; Cdc 0.25) against the engine's chiller curve. Gate: SEER_on within 0.5 %.
 * The fixture tables are test fixtures, stated here, not products.
 */
import { describe, expect, it } from 'vitest'
import { curveFuel, partLoadFactor, resolveCurve, ruhnauCop, type ResolvedCurve } from '../plantCurves'
import type { Weather } from '../types'

/** Regulation (EU) 813/2013 Annex III Table 5 (= BS EN 14825 Average): Tj −10 … 15 °C, hours. */
const AVERAGE: [number, number][] = [[-10, 1], [-9, 25], [-8, 23], [-7, 24], [-6, 27], [-5, 68], [-4, 91], [-3, 89], [-2, 165], [-1, 173], [0, 240], [1, 280], [2, 320], [3, 357], [4, 356], [5, 303], [6, 330], [7, 326], [8, 348], [9, 335], [10, 315], [11, 215], [12, 169], [13, 151], [14, 105], [15, 74]]
/** BS EN 14825 reference cooling season (Regulation (EU) 206/2012 Annex VII Table): Tj 17 … 40 °C, hours (2,602). */
const COOLING: [number, number][] = [[17, 205], [18, 227], [19, 225], [20, 225], [21, 216], [22, 215], [23, 218], [24, 197], [25, 178], [26, 158], [27, 137], [28, 109], [29, 88], [30, 63], [31, 39], [32, 31], [33, 24], [34, 17], [35, 13], [36, 9], [37, 4], [38, 3], [39, 1], [40, 0]]

/** Test fixture: an air-to-water heat pump, W35 and W55 at A−7, A2, A7, A12 (kW, COP). */
const TABLE = [
  { source_c: -7, flow_c: 35, capacity_kw: 6.0, cop: 2.6 }, { source_c: 2, flow_c: 35, capacity_kw: 7.0, cop: 3.3 },
  { source_c: 7, flow_c: 35, capacity_kw: 8.0, cop: 4.4 }, { source_c: 12, flow_c: 35, capacity_kw: 8.6, cop: 5.0 },
  { source_c: -7, flow_c: 55, capacity_kw: 5.2, cop: 1.8 }, { source_c: 2, flow_c: 55, capacity_kw: 6.2, cop: 2.3 },
  { source_c: 7, flow_c: 55, capacity_kw: 7.2, cop: 2.9 }, { source_c: 12, flow_c: 55, capacity_kw: 7.8, cop: 3.4 },
]
/** Test fixture: an air-cooled split, EER and cooling output by outdoor temperature. */
const CHILLER = [{ outdoor_c: 20, eer: 5.0, capacity_kw: 10 }, { outdoor_c: 25, eer: 4.4, capacity_kw: 9.6 }, { outdoor_c: 30, eer: 3.8, capacity_kw: 9.2 }, { outdoor_c: 35, eer: 3.2, capacity_kw: 8.8 }]

const hoursOf = (t: number[]): Weather['hours'] => ({ count: t.length, dry_bulb: Float64Array.from(t) } as unknown as Weather['hours'])
const docOf = (g: Record<string, unknown>) => ({ system_groups: [{ id: 'hp', service: 'heating', zones: ['z'], enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: null, capacity_kw: null, design_flow_c: 35, ...g }] }) as any
const resolved = (g: Record<string, unknown>, t: number[]): ResolvedCurve => {
  const a = resolveCurve(docOf(g), 0, hoursOf(t))
  if (!a.ok) throw new Error(JSON.stringify(a.issues))
  return a.curve
}
const HP = (x: Record<string, unknown> = {}) => ({ performance: { kind: 'heat_pump', points: TABLE, library: null, flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: 0.3, cd: null, ...x } })

/** Linear between stated points, held at the ends: the hand calculation's own reading of a one-axis table. */
const lin = (pts: [number, number][], x: number) => {
  if (x <= pts[0][0]) return pts[0][1]
  if (x >= pts[pts.length - 1][0]) return pts[pts.length - 1][1]
  for (let i = 0; i < pts.length - 1; i++) if (x <= pts[i + 1][0]) return pts[i][1] + ((x - pts[i][0]) / (pts[i + 1][0] - pts[i][0])) * (pts[i + 1][1] - pts[i][1])
  throw new Error('unreachable')
}

/**
 * BS EN 14825 SCOP_on, as the standard words it: Ph(Tj) = Pdesignh·(Tj − 16)/(Tdesignh − 16); the unit's declared
 * capacity Pdh(Tj) and COPd(Tj) at Tj; CR = Ph/Pdh; below the minimum modulation the unit cycles, COPbin = COPd·CRc /
 * (Cdh·CRc + 1 − Cdh), CRc = CR/rmin; above its capacity the electric backup elbu = Ph − Pdh at COP 1; SCOP_on =
 * Σ hj·Ph / Σ hj·((Ph − elbu)/COPbin + elbu).
 */
function handScop(cap: (t: number) => number, cop: (t: number) => number, pdesign: number, rmin: number, cd: number) {
  let heat = 0, elec = 0
  for (const [tj, hj] of AVERAGE) {
    const ph = (pdesign * (tj - 16)) / (-10 - 16)
    const pdh = cap(tj)
    const elbu = Math.max(0, ph - pdh)
    const cr = Math.min(1, ph / pdh)
    const crc = cr / rmin
    const copBin = cr >= rmin ? cop(tj) : (cop(tj) * crc) / (cd * crc + 1 - cd)
    heat += hj * ph
    elec += hj * ((ph - elbu) / copBin + elbu)
  }
  return heat / elec
}

/** The engine on a synthetic year: one hour per bin-hour at Tj, asking Ph(Tj); the heat pump gives up to its output, the rest at COP 1. */
function engineScop(c: ResolvedCurve, t: number[], pdesign: number) {
  const ask = t.map((tj) => (pdesign * (tj - 16)) / (-10 - 16))
  const served = ask.map((a, h) => Math.min(a, c.cap_w ? c.cap_w[h] : c.cap_const_w!))
  const run = curveFuel(c, served)
  let heat = 0, elec = 0
  for (let h = 0; h < t.length; h++) { heat += ask[h]; elec += run.fuel_w[h] + (ask[h] - served[h]) }
  return heat / elec
}
const binYear = (bins: [number, number][]) => bins.flatMap(([tj, hj]) => new Array(hj).fill(tj))

describe('Brief 130 (a): BS EN 14825 bin method against the engine', () => {
  const t = binYear(AVERAGE)
  it('the bin table is the standard\'s: 4,910 hours', () => expect(t.length).toBe(4910))
  it('rated table at W35: SCOP_on within 0.5 % of the hand calculation', () => {
    const w35 = TABLE.filter((p) => p.flow_c === 35)
    const cap = (x: number) => lin(w35.map((p) => [p.source_c, p.capacity_kw * 1000]), x)
    const cop = (x: number) => lin(w35.map((p) => [p.source_c, p.cop]), x)
    const pd = cap(-10)  // 6.0 kW: the table held below A−7
    const hand = handScop(cap, cop, pd, 0.3, 0.9)
    const eng = engineScop(resolved(HP(), t), t, pd)
    console.log(`Brief 130 hand SCOP_on W35 ${hand.toFixed(4)} engine ${eng.toFixed(4)} (${((eng / hand - 1) * 100).toFixed(3)} %)`)
    expect(Math.abs(eng / hand - 1)).toBeLessThan(0.005)
  })
  it('rated table at W55, with an output below the design load in the coldest bins (backup): within 0.5 %', () => {
    const w55 = TABLE.filter((p) => p.flow_c === 55)
    const cap = (x: number) => lin(w55.map((p) => [p.source_c, p.capacity_kw * 1000]), x)
    const cop = (x: number) => lin(w55.map((p) => [p.source_c, p.cop]), x)
    const pd = 6000  // above the W55 output at A−7 (5.2 kW): the backup runs in the coldest bins
    const hand = handScop(cap, cop, pd, 0.3, 0.9)
    const eng = engineScop(resolved({ ...HP(), design_flow_c: 55 }, t), t, pd)
    console.log(`Brief 130 hand SCOP_on W55 ${hand.toFixed(4)} engine ${eng.toFixed(4)} (${((eng / hand - 1) * 100).toFixed(3)} %)`)
    expect(Math.abs(eng / hand - 1)).toBeLessThan(0.005)
  })
  for (const flow of [35, 55]) it(`library ASHP (Ruhnau 2019) at W${flow}: within 0.5 %`, () => {
    const pd = 6000
    const cop = (x: number) => { const dt = Math.max(15, flow - x); return 6.08 - 0.09 * dt + 0.0005 * dt * dt }
    const hand = handScop(() => pd, cop, pd, 0.3, 0.9)
    const eng = engineScop(resolved({ capacity_kw: 6, design_flow_c: flow, performance: { ...HP().performance, points: null, library: 'ruhnau2019_ashp' } }, t), t, pd)
    console.log(`Brief 130 hand SCOP_on library W${flow} ${hand.toFixed(4)} engine ${eng.toFixed(4)} (${((eng / hand - 1) * 100).toFixed(3)} %)`)
    expect(Math.abs(eng / hand - 1)).toBeLessThan(0.005)
  })
})

describe('Brief 130 (a): hourly spot checks by hand', () => {
  it('inside the table: source 4.5 °C, flow 45 °C', () => {
    const c = resolved({ ...HP(), design_flow_c: 45 }, [4.5])
    // COP: W35 at 4.5 = 3.3 + 0.5·(4.4 − 3.3) = 3.85; W55 = 2.3 + 0.5·0.6 = 2.6; at 45 the mean, 3.225. Output 7.5 / 6.7 → 7.1 kW.
    expect(c.cop[0]).toBeCloseTo(3.225, 9)
    expect(c.cap_w![0]).toBeCloseTo(7100, 9)
    expect(c.outside[0]).toBe(0)
  })
  it('below the minimum modulation: A7/W35, 1.2 kW of 8 kW (PLR 0.15, CR 0.5), Cd 0.9 → COP 4.4 × 0.5/0.55 = 4.0', () => {
    const c = resolved(HP(), [7])
    const r = curveFuel(c, [1200])
    expect(r.cop_h[0]).toBeCloseTo(4.0, 9)
    expect(r.fuel_w[0]).toBeCloseTo(300, 9)
    expect(r.hours_cycling).toBe(1)
    // At the minimum modulation and above, the curve's COP.
    expect(curveFuel(c, [2400]).cop_h[0]).toBeCloseTo(4.4, 9)
  })
  it('a short heat pump whose water falls (Brief 120 P2b): its COP is read at the lower flow, its output at the stated one', () => {
    const c = resolved({ ...HP(), design_flow_c: 55 }, [7])
    // A7: W55 COP 2.9, W35 4.4; at 45 °C the mean, 3.65. Output stays at W55's 7.2 kW: 7.2 kW given is PLR 1.
    expect(curveFuel(c, [7200], [45]).cop_h[0]).toBeCloseTo(3.65, 9)
    expect(curveFuel(c, [7200], [60]).cop_h[0]).toBeCloseTo(2.9, 9)  // never above the curve's own flow
    expect(curveFuel(c, [7200]).cop_h[0]).toBeCloseTo(2.9, 9)
  })
  it('outside the table: A−15/W35 is held at A−7 (COP 2.6, 6 kW) and counted', () => {
    const c = resolved(HP(), [-15])
    expect(c.cop[0]).toBeCloseTo(2.6, 9)
    expect(c.cap_w![0]).toBeCloseTo(6000, 9)
    expect(c.outside[0]).toBe(1)
  })
  it('library ASHP: A2/W35, ΔT 33 → 6.08 − 2.97 + 0.5445 = 3.6545; A25/W35 held at ΔT 15 → 4.8425, counted', () => {
    expect(ruhnauCop('ruhnau2019_ashp', 35, 2).v).toBeCloseTo(3.6545, 9)
    const k = ruhnauCop('ruhnau2019_ashp', 35, 25)
    expect(k.v).toBeCloseTo(4.8425, 9); expect(k.out).toBe(true)
    expect(ruhnauCop('ruhnau2019_gshp', 35, 0).v).toBeCloseTo(10.29 - 0.21 * 35 + 0.0012 * 35 * 35, 9)
  })
  it('weather compensation: 55 °C at −3 °C to 35 °C at 15 °C; at 6 °C the flow is 45 °C, held outside', () => {
    const c = resolved(HP({ flow_curve: { outdoor_lo_c: -3, flow_at_lo_c: 55, outdoor_hi_c: 15, flow_at_hi_c: 35 } }), [6, -10, 20])
    expect(Array.from(c.flow_c!)).toEqual([45, 55, 35])
  })
  it('air delivery (air-to-air): 1 − Cd·(1 − CR), default Cd 0.25', () => {
    expect(partLoadFactor(0.15, 0.3, 0.25, 'air')).toBeCloseTo(1 - 0.25 * 0.5, 12)
    expect(partLoadFactor(0.15, 0.3, 0.9, 'water')).toBeCloseTo(0.5 / 0.55, 12)
    expect(partLoadFactor(0.5, 0.3, 0.9, 'water')).toBe(1)
  })
  it('labelled: the method names its source; the default Cd says it is BS EN 14825\'s', () => {
    const c = resolved(HP(), [7])
    expect(c.method).toMatch(/BS EN 14511/)
    expect(c.cd).toBe(0.9); expect(c.cd_from).toBe('BS EN 14825 default')
    expect(c.assumes.join(' ')).toMatch(/defrost/)
    const l = resolved({ capacity_kw: 6, performance: { ...HP().performance, points: null, library: 'ruhnau2019_ashp' } }, [7])
    expect(l.method).toMatch(/Ruhnau et al\. \(2019\) Sci Data 6:189/)
  })
})

describe('Brief 130: refusals by path (nothing is filled in)', () => {
  const issues = (g: Record<string, unknown>) => { const a = resolveCurve(docOf(g), 0, hoursOf([0])); return a.ok ? [] : a.issues.map((i) => i.path) }
  it('a grid with a gap, both points and library, a library curve without capacity, capacity beside points', () => {
    expect(issues(HP({ points: TABLE.slice(1) }))).toContain('system_groups[0].performance.points')
    expect(issues(HP({ library: 'ruhnau2019_ashp' }))).toContain('system_groups[0].performance')
    expect(issues(HP({ points: null, library: 'ruhnau2019_ashp' }))).toContain('system_groups[0].capacity_kw')
    expect(issues({ ...HP(), capacity_kw: 8 })).toContain('system_groups[0].capacity_kw')
  })
  it('a ground source without its temperature; a heat pump on cooling; no flow temperature; a min modulation of 0', () => {
    expect(issues({ ...HP(), source: 'ambient_ground' })).toContain('system_groups[0].performance.source_c')
    expect(issues({ ...HP(), service: 'cooling' })).toContain('system_groups[0].performance.kind')
    expect(issues({ ...HP(), design_flow_c: null })).toContain('system_groups[0].design_flow_c')
    expect(issues(HP({ min_modulation_ratio: 0 }))).toContain('system_groups[0].performance.min_modulation_ratio')
    expect(issues({ ...HP(), source: 'gas' })).toContain('system_groups[0].source')
  })
})

describe('Brief 130 (a): BS EN 14825 cooling (fixed capacity) against the engine\'s chiller curve', () => {
  it('SEER_on within 0.5 % of the hand calculation', () => {
    const cd = 0.25
    const eerAt = (x: number) => lin(CHILLER.map((p) => [p.outdoor_c, p.eer]), x)
    const capAt = (x: number) => lin(CHILLER.map((p) => [p.outdoor_c, p.capacity_kw * 1000]), x)
    const pd = capAt(35)  // Pdesignc = the declared capacity at 35 °C
    const pc = (tj: number) => (pd * (tj - 16)) / (35 - 16)
    // EN 14825 fixed capacity: EER at the anchors 20/25/30 °C with 1 − Cdc·(1 − Pc/Pdc), EER(35) as rated; linear between, held outside.
    const anchors: [number, number][] = [20, 25, 30, 35].map((x) => [x, x === 35 ? eerAt(35) : eerAt(x) * (1 - cd * (1 - pc(x) / capAt(x)))])
    let cool = 0, elec = 0
    for (const [tj, hj] of COOLING) { cool += hj * pc(tj); elec += (hj * pc(tj)) / lin(anchors, tj) }
    const hand = cool / elec
    const t = binYear(COOLING)
    expect(t.length).toBe(2602)
    const a = resolveCurve({ system_groups: [{ id: 'ac', service: 'cooling', zones: ['z'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: null, capacity_kw: null, performance: { kind: 'chiller', points: CHILLER, delivers_to: 'air', min_modulation_ratio: 1, cd: null } }] } as any, 0, hoursOf(t))
    if (!a.ok) throw new Error(JSON.stringify(a.issues))
    const run = curveFuel(a.curve, t.map(pc))
    const eng = t.reduce((s, x) => s + pc(x), 0) / run.fuel_w.reduce((s, x) => s + x, 0)
    console.log(`Brief 130 hand SEER_on ${hand.toFixed(4)} engine ${eng.toFixed(4)} (${((eng / hand - 1) * 100).toFixed(3)} %)`)
    expect(Math.abs(eng / hand - 1)).toBeLessThan(0.005)
  })
})

describe('Brief 130: the curve in the run (capacity each hour, Brief 120 top-up) and in Systems (electricity each hour)', async () => {
  const fs = await import('node:fs')
  const { REFEREE_OPTIONS, runModel } = await import('../model')
  const { runSystems, readSeasonalCop } = await import('../systems')
  const { ModelDocument } = await import('../../schema/model')
  const { cooledRoomDocument } = await import('./cooledRoom')
  const { MOS, readMos } = await import('./denver')
  const W = readMos(fs.readFileSync(MOS))
  const OPT = { ...REFEREE_OPTIONS, internal_gains: 'none' as const }
  const mk = (groups: (zs: string[]) => any[]) => {
    const c = cooledRoomDocument()
    const d: any = structuredClone(c.doc)
    for (const z of d.zones) z.setpoints = { ...z.setpoints, heat_c: 20, cool_c: null }
    d.system_groups = groups(d.zones.map((z: any) => z.id))
    const doc = ModelDocument.parse(d)
    const r = runModel(doc, W, c.lib, OPT)
    const s = runSystems(doc, r, W.hours)
    if (!s.ok) throw new Error(JSON.stringify(s.missing))
    return { doc, r, s: s.systems }
  }
  const flatTable = (cop: number, kw: number) => [-20, 40].flatMap((x) => [30, 60].map((f) => ({ source_c: x, flow_c: f, cop, capacity_kw: kw })))
  const perf = (x: Record<string, unknown>) => ({ kind: 'heat_pump', points: null, library: null, flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: 1e-9, cd: null, ...x })

  it('a flat curve (COP 3, 0.6 kW every hour, no cycling) is the fixed SCOP 3 at capacity_kw 0.6, value for value', () => {
    const fixed = mk((zs) => [{ id: 'hp', service: 'heating', zones: zs, enabled: true, share_pct: 60, source: 'ambient_air', efficiency_metric: 3, capacity_kw: 0.6 }, { id: 'boiler', service: 'heating', zones: zs, enabled: true, share_pct: 40, source: 'gas', efficiency_metric: 0.9 }])
    const curve = mk((zs) => [{ id: 'hp', service: 'heating', zones: zs, enabled: true, share_pct: 60, source: 'ambient_air', efficiency_metric: null, design_flow_c: 45, performance: perf({ points: flatTable(3, 0.6) }) }, { id: 'boiler', service: 'heating', zones: zs, enabled: true, share_pct: 40, source: 'gas', efficiency_metric: 0.9 }])
    curve.r.zones.forEach((z, i) => expect(Array.from(z.hourly.heating_w)).toEqual(Array.from(fixed.r.zones[i].hourly.heating_w)))
    expect(curve.r.plants[0].hours_short).toBe(fixed.r.plants[0].hours_short)
    for (const id of ['hp', 'boiler']) {
      const a = fixed.s.groups.find((g) => g.id === id)!, b = curve.s.groups.find((g) => g.id === id)!
      expect(b.served_kwh).toBeCloseTo(a.served_kwh, 6)
      for (let h = 0; h < W.hours.count; h++) expect(b.fuel_w[h]).toBeCloseTo(a.fuel_w[h], 6)
    }
    expect(readSeasonalCop(curve.s, 'hp')).toBeCloseTo(3, 9)
  })
  it('a real curve: the output falls in the cold, the rooms are topped up by the electric backup, and the COP follows the outdoor air', () => {
    const r = mk((zs) => [{ id: 'hp', service: 'heating', zones: zs, enabled: true, share_pct: 60, source: 'ambient_air', efficiency_metric: 3.2, design_flow_c: 45, performance: perf({ points: TABLE.map((p) => ({ ...p, capacity_kw: p.capacity_kw / 8 })), min_modulation_ratio: 0.3 }) }, { id: 'backup', service: 'heating', zones: zs, enabled: true, share_pct: 40, source: 'electricity', efficiency_metric: 1 }])
    const p = r.r.plants[0]
    const c = r.s.curves[0]
    expect(c.id).toBe('hp')
    // The plant never gives more than the curve's output that hour.
    const cap = resolveCurve(r.doc, 0, W.hours)
    if (!cap.ok) throw new Error('curve')
    let colder = 0, warmer = 0, nc = 0, nw = 0
    for (let h = 0; h < W.hours.count; h++) {
      const given = p.zones.reduce((a, z) => a + z.given_w[h], 0)
      expect(given).toBeLessThanOrEqual(cap.curve.cap_w![h] * (1 + 1e-9) + 1e-6)
      if (!(given > 0)) continue
      if (W.hours.dry_bulb[h] < -5) { colder += c.cop_h[h]; nc++ } else if (W.hours.dry_bulb[h] > 5) { warmer += c.cop_h[h]; nw++ }
    }
    expect(p.hours_short).toBeGreaterThan(50)
    expect(colder / nc).toBeLessThan(warmer / nw)
    // Top-up (Brief 120): the electric backup (40 %, no capacity) carries what the heat pump could not, so no room is short.
    const backup = r.s.groups.find((g) => g.id === 'backup')!
    const rooms0 = r.r.zones.reduce((a, z) => a + z.annual.heating_kwh, 0)
    expect(backup.served_kwh).toBeGreaterThan(0.4 * rooms0 + 1)
    for (const z of r.r.zones) expect(z.annual.system_short_heating_hours_in_use ?? 0).toBe(0)
    // Rule 9: what the groups serve is the rooms' heating; the stated SCOP is shown, not used.
    const rooms = r.r.zones.reduce((a, z) => a + z.annual.heating_kwh, 0)
    expect(r.s.groups.reduce((a, g) => a + (g.service === 'heating' ? g.served_kwh : 0), 0)).toBeCloseTo(rooms, 6)
    expect(c.stated_metric).toBe(3.2)
    expect(r.s.not_modelled.some((m) => m.path === 'system_groups[0].efficiency_metric')).toBe(true)
    const seasonal = readSeasonalCop(r.s, 'hp')!
    expect(seasonal).toBeGreaterThan(1.8); expect(seasonal).toBeLessThan(5)
    console.log(`Brief 130 cooled room, Denver: seasonal COP ${seasonal.toFixed(3)} from the curve (stated SCOP 3.2), ${p.hours_short} h short, ${c.hours_cycling} h cycling, ${c.hours_outside_table} h outside the table`)
  })
  it('no performance: the curves list is empty and no group changes (the fixed path, as before)', () => {
    const r = mk((zs) => [{ id: 'hp', service: 'heating', zones: zs, enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: 3, capacity_kw: 1 }])
    expect(r.s.curves).toEqual([])
    const g = r.s.groups[0]
    for (let h = 0; h < W.hours.count; h += 97) expect(g.fuel_w[h]).toBeCloseTo(r.r.plants[0].zones.reduce((a, z) => a + z.given_w[h], 0) / 3, 9)
  })
})
