/**
 * Brief 136 referee (a): overshading against hand trigonometry (docs/briefs/active/136_overshading.md, gates A1–A5,
 * written before any result was looked at). A south wall 20 m long, 0–6 m high; a block 10 m south of it, 1020 m long,
 * 12 m high, 5 m deep.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEpw } from '../epw'
import { runModel, REFEREE_OPTIONS } from '../model'
import { runMonthly } from '../monthly'
import { sunPosition } from '../solar'
import { OBSTRUCTION_METHOD, siteGeometry, siteShading, skyRatios, sunlitFraction, sunlitTable, tableAt, zoneHeights } from '../obstructions'
import { ModelDocument } from '../../schema/model'
import { airBoxDocument, AIR_SPEC } from './airBox'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const W = await parseEpw(new Uint8Array(fs.readFileSync(repo(AIR_SPEC.weather.file))))

const BLOCK = { id: 'block', footprint: [[-500, -15], [520, -15], [520, -10], [-500, -10]] as [number, number][], bottom_m: 0, top_m: 12 }

/** The air box as a 20 × 10 × 6 m room, today's air, no openings; with the obstructions given. */
function box(obstructions?: unknown, glazing = true) {
  const { doc, lib } = airBoxDocument(glazing ? 'R2_single' : 'R1_q5')
  const d: any = structuredClone(doc)
  d.building.air = { method: 'today', exponent: null, single_sided_turbulence: null }
  d.controls = []
  const z = d.zones[0]
  z.polygon = [[0, 0], [20, 0], [20, 10], [0, 10]]; z.area_m2 = 200; z.height_m = 6
  const area: Record<string, number> = { south: 120, north: 120, east: 60, west: 60, roof: 200, floor: 200 }
  for (const s of d.surfaces) {
    s.openings = []
    if (area[s.id] != null) s.area_m2 = area[s.id] - (s.id === 'south' ? d.surfaces.filter((x: any) => x.kind === 'glazing').reduce((t: number, x: any) => t + x.area_m2, 0) : 0)
  }
  if (obstructions !== undefined) d.obstructions = obstructions
  return { doc: ModelDocument.parse(d), lib }
}

const hand = (altDeg: number, dAz: number) => {
  const dist = 10 / Math.cos((dAz * Math.PI) / 180)
  const top = 12 - dist * Math.tan((altDeg * Math.PI) / 180)
  return Math.min(1, Math.max(0, 1 - Math.max(0, top) / 6))
}

describe('Brief 136 overshading: hand calculation (gates A1–A5)', () => {
  const { doc } = box({ self_shading: false, blocks: [BLOCK], trees: [] })
  const geo = siteGeometry(doc)
  const key = geo.sampleOf[doc.surfaces.findIndex((s) => s.id === 'south')]!

  it('A1: the exact column evaluation matches the shadow height by trigonometry', () => {
    const cases: [number, number, number][] = [[45, 180, 4 / 6], [40, 180, 0.3985], [30, 180, 0], [60, 180, 1], [40, 210, 0.6148]]
    for (const [alt, az, want] of cases) {
      expect(Math.abs(hand(alt, az - 180) - want)).toBeLessThan(5e-4)  // the brief's numbers are the hand formula's
      expect(Math.abs(sunlitFraction(geo, key, alt, az) - want)).toBeLessThan(0.002)
    }
  })

  it('A2: the 3° table, interpolated, within 0.02 of the same', () => {
    const t = sunlitTable(geo, key)
    for (const [alt, az] of [[45, 180], [40, 180], [30, 180], [60, 180], [40, 210], [41.3, 197.7]]) {
      expect(Math.abs(tableAt(t, 180, 90, alt, az) - hand(alt, az - 180))).toBeLessThan(0.02)
    }
  })

  it('A3: London, 21 March and 21 June, each daylight hour on the south wall, within 0.02 (MISSED at the two lowest hours)', () => {
    // Recorded miss (docs/audit/136/referee.md): with the sun 4.3° up and 84° round from the wall's normal (21 March,
    // 06:00–07:00 and 17:00–18:00) the shadow height changes from 0 to 0.68 of the wall between the 3° and 6° grid rows,
    // and the bilinear table gives 0.292 against 0.185 by hand (0.107 off). Every other hour is within 0.02. The cos θ
    // weight of those hours is 0.106 at 16 W/m² of direct normal or less in London in March, so the day's beam on the
    // wall is within 1 % (asserted below). Not tuned: the grid is the brief's.
    const t = sunlitTable(geo, key)
    let n = 0, misses = 0, beamT = 0, beamH = 0
    for (const doy of [80, 172]) for (let h = 4.5; h < 21; h += 1) {
      const p = sunPosition(51.5, doy, h)
      if (!p.above_horizon) continue
      const alt = (p.altitude * 180) / Math.PI, az = (p.azimuth * 180) / Math.PI
      if (Math.abs(az - 180) >= 89) continue  // the sun behind (or grazing) the wall: no beam on it
      const err = Math.abs(tableAt(t, 180, 90, alt, az) - hand(alt, az - 180))
      const cosT = Math.cos(p.altitude) * Math.cos(((az - 180) * Math.PI) / 180)
      beamT += cosT * tableAt(t, 180, 90, alt, az); beamH += cosT * hand(alt, az - 180)
      if (err >= 0.02) { misses++; expect(alt).toBeLessThan(6); expect(err).toBeLessThan(0.11) }
      n++
    }
    expect(n).toBeGreaterThan(15)
    expect(misses).toBe(2)
    expect(Math.abs(beamT / beamH - 1)).toBeLessThan(0.01)
  })

  it('A4: sky view ratio of the wall against the infinite strip, R = 1 − [√(D²+H²) − √(D²+(H−h)²)]/h = 0.3402', () => {
    const want = 1 - (Math.sqrt(100 + 144) - Math.sqrt(100 + 36)) / 6
    expect(want).toBeCloseTo(0.3402, 4)
    const r = skyRatios(sunlitTable(geo, key), 180, 90)
    expect(Math.abs(r.iso - want)).toBeLessThan(0.015)
  })

  it('A5: no obstructions field, and an empty one, give bit-identical results (hourly and monthly)', () => {
    const a = box(undefined), b = box({ self_shading: false, blocks: [], trees: [] })
    const opts = { ...REFEREE_OPTIONS, internal_gains: 'none' as const }
    const ra = runModel(a.doc, W, a.lib, opts), rb = runModel(b.doc, W, b.lib, opts)
    expect(ra.obstructions).toBeUndefined()
    expect(Array.from(rb.zones[0].hourly.heating_w)).toEqual(Array.from(ra.zones[0].hourly.heating_w))
    expect(Array.from(rb.zones[0].hourly.cooling_w)).toEqual(Array.from(ra.zones[0].hourly.cooling_w))
    expect(rb.zones[0].breakdown).toEqual(ra.zones[0].breakdown)
    const mo = { solar: REFEREE_OPTIONS.solar, glazing_solar: 'optical' as const, internal_gains: 'none' as const }
    expect(runMonthly(b.doc, W, b.lib, mo).zones[0].breakdown).toEqual(runMonthly(a.doc, W, a.lib, mo).zones[0].breakdown)
  })

  it('the block takes sun off the south wall and window in the run and the monthly estimate, labelled', () => {
    const a = box(undefined), b = box({ self_shading: false, blocks: [BLOCK], trees: [] })
    const opts = { ...REFEREE_OPTIONS, internal_gains: 'none' as const }
    const ra = runModel(a.doc, W, a.lib, opts), rb = runModel(b.doc, W, b.lib, opts)
    const sol = (r: typeof ra) => r.zones[0].breakdown.filter((l) => l.term === 'solar_transmitted').reduce((t, l) => t + l.kwh, 0)
    expect(sol(rb)).toBeLessThan(sol(ra) * 0.8)
    expect(rb.zones[0].annual.heating_kwh).toBeGreaterThan(ra.zones[0].annual.heating_kwh)
    const o = rb.obstructions!
    expect(o.method).toMatch(/Brief 136/)
    const south = o.surfaces.find((s) => s.surface_id === 'south')!
    expect(south.beam_sunlit_fraction).toBeLessThan(0.6)
    expect(o.surfaces.find((s) => s.surface_id === 'north')!.beam_sunlit_fraction).toBe(1)
    expect(o.facades.find((f) => f.azimuth_deg === 180)!.sky_view_pct).toBeLessThan(60)
    const mo = { solar: REFEREE_OPTIONS.solar, glazing_solar: 'optical' as const, internal_gains: 'none' as const }
    const msol = (r: ReturnType<typeof runMonthly>) => r.zones[0].breakdown.filter((l) => l.term === 'solar_transmitted').reduce((t, l) => t + l.kwh, 0)
    expect(msol(runMonthly(b.doc, W, b.lib, mo))).toBeLessThan(msol(runMonthly(a.doc, W, a.lib, mo)) * 0.8)
  })

  it('self-shading: an L-shaped zone shades its own inner wall; a plain box does not shade itself', () => {
    const L = box({ self_shading: true, blocks: [], trees: [] }).doc as any
    const d: any = structuredClone(L)
    // L: 20 × 10 with a 6 × 10 wing to the south at the east end (x 14–20, y −10–0).
    d.zones[0].polygon = [[0, 0], [14, 0], [14, -10], [20, -10], [20, 10], [0, 10]]
    const dl = ModelDocument.parse(d)
    const g = siteGeometry(dl)
    const k = g.sampleOf[dl.surfaces.findIndex((s) => s.id === 'south')]!
    // The south-facing edges are y = 0 (x 0–14, inner) and y = −10 (x 14–20, the wing's end). Sun from the south-east,
    // low: the wing (x 14–20) shades the inner wall's east end.
    expect(sunlitFraction(g, k, 10, 120)).toBeLessThan(0.99)
    expect(sunlitFraction(g, k, 10, 240)).toBeCloseTo(1, 6)
    const plain = siteGeometry(box({ self_shading: true, blocks: [], trees: [] }).doc)
    const pk = plain.sampleOf[0]!  // the south wall
    for (const az of [100, 180, 260]) expect(sunlitFraction(plain, pk, 20, az)).toBe(1)
  })

  it('a tree passes its stated transmittance by season', () => {
    const tree = { id: 't', footprint: [[-500, -15], [520, -15], [520, -10], [-500, -10]] as [number, number][], bottom_m: 0, top_m: 12, transmittance_summer: 0.3, transmittance_winter: 0.7, summer_months: [5, 6, 7, 8, 9] }
    const g = siteGeometry(box({ self_shading: false, blocks: [], trees: [tree] }).doc)
    const k = g.sampleOf[0]!
    // At 45° the lower 2 m of 6 is behind the crown: 4/6 + 2/6·τ.
    expect(sunlitFraction(g, k, 45, 180, [0.3])).toBeCloseTo(4 / 6 + (2 / 6) * 0.3, 2)
    expect(sunlitFraction(g, k, 45, 180, [0.7])).toBeCloseTo(4 / 6 + (2 / 6) * 0.7, 2)
  })

  it('reports how long the tables took', () => {
    const { doc: d } = box({ self_shading: true, blocks: [BLOCK], trees: [] })
    const sh = siteShading(d, W, REFEREE_OPTIONS.solar)!
    expect(sh.results().ms).toBeLessThan(1000)
  })

  it('the label says windows are spread along their wall, the largest difference from EnergyPlus (review M1)', () => {
    expect(OBSTRUCTION_METHOD).toContain('spread along its whole wall edge')
    expect(OBSTRUCTION_METHOD).toContain('639 kWh here against 328 kWh in EnergyPlus')
  })

  it('a basement zone (negative floor) sits below ground, not on the ground floor (review L2)', () => {
    const z = (id: string, floor: number, height_m: number) => ({ id, floor, height_m, storeys: 1, polygon: [[0, 0], [10, 0], [10, 10], [0, 10]] })
    const h = zoneHeights({ zones: [z('b2', -2, 2.5), z('b1', -1, 3), z('g', 0, 4), z('f1', 1, 3)] } as unknown as ModelDocument)
    expect(h).toEqual([{ z0: -5.5, z1: -3 }, { z0: -3, z1: 0 }, { z0: 0, z1: 4 }, { z0: 4, z1: 7 }])
  })
})
