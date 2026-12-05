/**
 * Brief 123: the EnergyPlus input for the worked example community centre. Checks what EnergyPlus would only catch at
 * run time, or not at all: every window lies in its host and faces the same way, the two sides of a wall between rooms
 * face opposite ways, glazing and opaque areas match the document, the schedules file has a value for every hour, and a
 * model EnergyPlus cannot take yet is refused in words.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildDocument } from '../../../sim2/geometry/toDocument'
import { upgradePlan } from '../../../sim2/geometry/plan'
import { preflight, simulate } from '../../../sim2/run/seam'
import { CONSTRUCTIONS } from '../../../sim2/run/library'
import { toEnergyPlus } from '../toEnergyPlus'
import { energyPlusInput } from '../../../sim2/run/energyplus'
import { MOS, readMos } from '../../engine/__tests__/denver'

const W = readMos(readFileSync(MOS))
const WEATHER = { weather: W, file_name: 'denver.mos', station: 'Denver', sha256: W.sha256, source: 'local' as const }
const plan = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../docs/examples/community_centre.plan.json'), 'utf8'))
const built = buildDocument(upgradePlan(plan.plan))
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const doc = built.doc as any

type V = [number, number, number]
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: V) => Math.hypot(...a)
/** Area-weighted normal (Newell) of a counterclockwise polygon seen from outside: points out, length = area. */
function newell(p: V[]): V {
  let n: V = [0, 0, 0]
  for (let i = 0; i < p.length; i++) { const c = cross(p[i], p[(i + 1) % p.length]); n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]] }
  return [n[0] / 2, n[1] / 2, n[2] / 2]
}
const surfPts = (o: any): V[] => o.vertices.map((v: any) => [v.vertex_x_coordinate, v.vertex_y_coordinate, v.vertex_z_coordinate])
const winPts = (o: any): V[] => [1, 2, 3, 4].map((i) => [o[`vertex_${i}_x_coordinate`], o[`vertex_${i}_y_coordinate`], o[`vertex_${i}_z_coordinate`]])
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function prepare(d: any) {
  const ours = simulate(d, { weather: WEATHER })
  if (!ours.ok) throw new Error(JSON.stringify(ours.missing))
  return energyPlusInput(d, ours.results, { weather: WEATHER })
}

describe('EnergyPlus input (Brief 123)', () => {
  const prep = prepare(doc)
  if (!prep.ok) throw new Error(JSON.stringify(prep.missing))
  const ep = prep.input.epjson as any
  const surfaces = ep['BuildingSurface:Detailed'] as Record<string, any>
  const windows = (ep['FenestrationSurface:Detailed'] ?? {}) as Record<string, any>

  it('has one EnergyPlus zone per zone, each with ideal loads where heated or cooled', () => {
    expect(Object.keys(ep.Zone)).toHaveLength(doc.zones.length)
    const conditioned = prep.input.zones.filter((z) => z.heated || z.cooled).length
    expect(Object.keys(ep['ZoneHVAC:IdealLoadsAirSystem'] ?? {})).toHaveLength(conditioned)
  })

  it("long-wave view factors (Dec 2026): every room's surfaces, each row summing to 1, reciprocal by area, labelled", () => {
    const vf = ep['ZoneProperty:UserViewFactors:BySurfaceName'] as Record<string, any>
    expect(Object.keys(vf)).toHaveLength(doc.zones.length)
    const zoneOf = new Map<string, string>()
    for (const [n, o] of Object.entries(surfaces)) zoneOf.set(n, o.zone_name)
    for (const [n, o] of Object.entries(windows)) zoneOf.set(n, zoneOf.get(o.building_surface_name)!)
    for (const o of Object.values(vf)) {
      const rows = new Map<string, number>()
      const f = new Map<string, number>()
      for (const v of o.view_factors) { rows.set(v.from_surface, (rows.get(v.from_surface) ?? 0) + v.view_factor); f.set(`${v.from_surface}|${v.to_surface}`, v.view_factor) }
      // Every heat-transfer surface of the zone is in it.
      const mine = [...zoneOf].filter(([, z]) => z === o.zone_or_zonelist_or_space_or_spacelist_name).map(([n]) => n)
      expect([...rows.keys()].sort()).toEqual(mine.sort())
      for (const t of rows.values()) expect(t).toBeCloseTo(1, 4)
      // F_ij / F_ji = A_j / A_i, and F_ij = A_j / ΣA is the same for every i.
      for (const i of mine) for (const j of mine) expect(f.get(`${i}|${j}`)).toBeCloseTo(f.get(`${mine[0]}|${j}`)!, 6)
    }
    expect(prep.input.notes.some((x) => /in proportion to their area/.test(x))).toBe(true)
  })

  it('every window lies in its host and faces the same way', () => {
    for (const [name, w] of Object.entries(windows)) {
      const host = surfaces[w.building_surface_name]
      expect(host, name).toBeTruthy()
      const nw = newell(winPts(w)), nh = newell(surfPts(host))
      expect(dot(nw, nh) / len(nw) / len(nh), name).toBeGreaterThan(0.9999)
      // In the host's plane.
      const h0 = surfPts(host)[0]
      for (const p of winPts(w)) expect(Math.abs(dot(sub(p, h0), nh) / len(nh)), name).toBeLessThan(1e-4)
    }
  })

  it('the two sides of a surface between rooms face opposite ways, with the same area', () => {
    const pairs = Object.entries(surfaces).filter(([, s]) => s.outside_boundary_condition === 'Surface')
    expect(pairs.length).toBeGreaterThan(0)
    for (const [name, s] of pairs) {
      const twin = surfaces[s.outside_boundary_condition_object]
      expect(twin.outside_boundary_condition_object).toBe(name)
      const a = newell(surfPts(s)), b = newell(surfPts(twin))
      expect(dot(a, b) / len(a) / len(b)).toBeLessThan(-0.9999)
      expect(len(a)).toBeCloseTo(len(b), 6)
    }
  })

  it('glazing and outside opaque areas match the document', () => {
    const glazing = doc.surfaces.filter((s: any) => s.kind === 'glazing').reduce((t: number, s: any) => t + s.area_m2, 0)
    const epGlazing = Object.values(windows).reduce((t, w) => t + len(newell(winPts(w))), 0)
    expect(epGlazing).toBeCloseTo(glazing, 3)
    const opaque = doc.surfaces.filter((s: any) => (s.kind === 'wall' || s.kind === 'roof') && s.zone_b === 'outside').reduce((t: number, s: any) => t + s.area_m2, 0)
    const epOuter = Object.values(surfaces).filter((s) => s.outside_boundary_condition === 'Outdoors').reduce((t, s) => t + len(newell(surfPts(s))), 0)
    expect(epOuter - epGlazing).toBeCloseTo(opaque, 3)
  })

  it('the schedules file has a header and a value in every column for each of the 8,760 hours', () => {
    const lines = prep.input.schedules_csv.trim().split('\n')
    expect(lines).toHaveLength(8761)
    const cols = lines[0].split(',').length
    for (const l of lines.slice(1)) expect(l.split(',')).toHaveLength(cols)
    for (const s of Object.values(ep['Schedule:File'] ?? {}) as any[]) expect(s.column_number).toBeLessThanOrEqual(cols)
  })

  it("thermal bridging (Brief 126): each room's W/K as air at standard density, the wall's U the run's own, labelled", () => {
    const ours = simulate(doc, { weather: WEATHER })
    if (!ours.ok) throw new Error('ran')
    const inf = ep['ZoneInfiltration:DesignFlowRate'] as Record<string, any>
    const rho = 101325 / (287 * 293.15)
    let n = 0
    ours.results.zones.forEach((z: any, zi: number) => {
      const H = z.conductances.bridging.total_w_per_k
      const o = Object.entries(inf).find(([k]) => k === `${prep.input.zones[zi].ep_name} thermal bridging`)?.[1]
      if (!(H > 0)) { expect(o).toBeUndefined(); return }
      n++
      expect(o.density_basis).toBe('Standard')
      // The peak flow is the hour with the driest air: ρ_std·c_p·V = H to within c_p's humidity term (under 1 %).
      expect(rho * 1004.84 * o.design_flow_rate).toBeGreaterThan(H * 0.99)
      expect(rho * 1004.84 * o.design_flow_rate).toBeLessThanOrEqual(H * (1 + 1e-6))
    })
    expect(n).toBeGreaterThan(0)
    expect(prep.input.notes.some((t: string) => /Thermal bridging: EnergyPlus has no linear bridge/.test(t))).toBe(true)
  })

  it('a performance curve\'s hourly output is not carried, and the notes say so by name (Brief 130, review M1)', () => {
    const d = structuredClone(prep.doc) as any
    const g = d.system_groups.find((x: any) => x.enabled && x.service === 'heating')
    expect(g).toBeTruthy()
    Object.assign(g, { label: 'Test heat pump', source: 'ambient_air', efficiency_metric: null, capacity_kw: 6, design_flow_c: g.design_flow_c ?? 45,
      performance: { kind: 'heat_pump', points: null, library: 'ruhnau2019_ashp', flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: 0.3, cd: null } })
    const ours = simulate(d, { weather: WEATHER })
    if (!ours.ok) throw new Error('run: ' + JSON.stringify(ours.missing))
    const r = toEnergyPlus(d, W, preflight(d, WEATHER, CONSTRUCTIONS).library, ours.results)
    expect(r.notes.some((n: string) => n.includes('"Test heat pump" follows a heat pump performance curve') && /not given to EnergyPlus/.test(n))).toBe(true)
  })

  it('weather-driven air: each room takes the run\'s own hourly air (17 Nov 2026), labelled; no vents or fixed ach of its own', () => {
    const d = structuredClone(prep.doc) as any
    d.building.air = { ...d.building.air, method: 'weather_driven', exponent: 0.67, single_sided_turbulence: false }
    d.building.site = { ...d.building.site, terrain: 'suburban' }
    // Windows that open need a rule on the control map for weather-driven air; this check is about the air, so they stay shut.
    for (const sf of d.surfaces) sf.openings = sf.openings.filter((o: any) => o.kind !== 'operable')
    d.controls = d.controls.filter((c: any) => c.target.kind !== 'window')
    const ours = simulate(d, { weather: WEATHER })
    if (!ours.ok) throw new Error('run: ' + JSON.stringify(ours.missing))
    const lib = preflight(d, WEATHER, CONSTRUCTIONS).library
    const r = toEnergyPlus(d, W, lib, ours.results)
    const inf = Object.values((r.epjson as any)['ZoneInfiltration:DesignFlowRate'] ?? {}) as any[]
    expect(inf.length).toBeGreaterThan(0)
    for (const o of inf) expect(o.design_flow_rate_calculation_method).toBe('Flow/Zone')
    expect(r.notes.some((n: string) => /checks the fabric, sun, mass, gains and setpoints but not the air/.test(n))).toBe(true)
    expect(Object.keys((r.epjson as any)['ZoneVentilation:WindandStackOpenArea'] ?? {})).toHaveLength(0)
  })
  it('weather-driven air with a run that has none (today\'s air): refused in words', () => {
    const d = structuredClone(prep.doc) as any
    d.building.air = { ...d.building.air, method: 'weather_driven' }
    const ours = simulate(doc, { weather: WEATHER })
    if (!ours.ok) throw new Error('run')
    const lib = preflight(prep.doc, WEATHER, CONSTRUCTIONS).library
    expect(() => toEnergyPlus(d, W, lib, ours.results)).toThrow(/weather-driven air/)
  })
})

describe('EnergyPlus input: overshading (Brief 136)', () => {
  const NEIGHBOUR = { id: 'south_block', footprint: [[-10, -32], [46, -32], [46, -12], [-10, -12]], bottom_m: 0, top_m: 15 }
  const TREE = { id: 'oak', footprint: [[-12, 2], [-4, 2], [-4, 10], [-12, 10]], bottom_m: 2, top_m: 10, transmittance_summer: 0.36, transmittance_winter: 0.81, summer_months: [5, 6, 7, 8, 9] }

  it('a document without obstructions gets no shading objects (today\'s input)', () => {
    const p = prepare(doc)
    if (!p.ok) throw new Error('prepare')
    const e = p.input.epjson as any
    expect(e['Shading:Site:Detailed']).toBeUndefined()
    // PR #87: a window's frame (overhang, sill, fins) is its own Shading:Building:Detailed; nothing else is.
    expect(Object.keys(e['Shading:Building:Detailed'] ?? {}).every((k) => /_(overhang|sill|fin_left|fin_right)$/.test(k))).toBe(true)
    expect(e.ShadowCalculation).toBeUndefined()
  })

  it('neighbours and trees go in as site shading round each outside surface, own wings as building shading, in front of it', () => {
    const d = { ...structuredClone(doc), obstructions: { self_shading: true, blocks: [NEIGHBOUR], trees: [TREE] } }
    const p = prepare(d)
    if (!p.ok) throw new Error(JSON.stringify(p.missing))
    const e = p.input.epjson as any
    const site = Object.values(e['Shading:Site:Detailed'] ?? {}) as any[]
    const bldg = Object.values(e['Shading:Building:Detailed'] ?? {}) as any[]
    expect(site.length).toBeGreaterThan(0)
    expect(bldg.length).toBeGreaterThan(0)  // the L's own wings
    // Each tree face carries √τ by month (two faces crossed: τ through the crown).
    const treeFaces = site.filter((s) => s.transmittance_schedule_name)
    expect(treeFaces.length).toBeGreaterThan(0)
    const sched = e['Schedule:File'][treeFaces[0].transmittance_schedule_name]
    const col = p.input.schedules_csv.split('\n').slice(1, 8761).map((l) => Number(l.split(',')[sched.column_number - 1]))
    expect(col[0]).toBeCloseTo(Math.sqrt(0.81), 5)       // January
    expect(col[24 * 181]).toBeCloseTo(Math.sqrt(0.36), 5) // July
    expect(p.input.notes.some((n) => /Overshading \(Brief 136\)/.test(n))).toBe(true)
    for (const s of [...site, ...bldg]) expect(s.number_of_vertices).toBe(s.vertices.length)
  })
})
