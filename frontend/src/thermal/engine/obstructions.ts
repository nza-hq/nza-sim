/**
 * Brief 136: overshading of the outside surfaces by neighbouring buildings, trees and the building's own zones.
 *
 * Geometry. The document holds each surface's area, tilt and azimuth, not its corners, and each zone's floor polygon,
 * floor, storeys and storey height. A zone is taken as its polygon (turned by building.orientation_deg about the origin)
 * extruded from z0 (the storey heights below its floor) to z0 + storeys × height_m. An outside wall or window of a zone
 * sits on the zone polygon's edges whose outward normal has its azimuth (±1°), on the parts of them not against another
 * zone; every surface on one such edge group takes the group's sunlit fraction (the document does not say where along
 * the edge a window is: stated approximation). A roof or rooflight is its zone's polygon at the zone's top, the parts no
 * zone stands on; a pitched roof is taken flat at its zone's top (a loft is a box of its mean height). A surface that
 * cannot be placed keeps the open sky and is listed (`not_placed`), never silently dropped.
 *
 * Sunlit fraction. For a sun direction at altitude α and azimuth γ the ray's plan path from a vertical line on a wall
 * (or a point on a roof) is the same at every height, so a prism it crosses between plan distances d_in and d_out
 * shades exactly the heights z ∈ [z_b − d_out·tan α, z_t − d_in·tan α] of that line. Walls are sampled at columns about
 * 0.5 m apart (4 to 24 an edge), roofs at a grid of about 100 points. A tree passes its stated transmittance;
 * overlapping trees multiply. The fraction is tabulated once per surface group on a sky grid of GRID_DEG in altitude and
 * azimuth and bilinearly interpolated at each hour's sun position (the run's own sun track), leaving out grid nodes
 * behind the surface.
 *
 * Sky. Isotropic sky view ratio R_iso = Σ f·cos θ dΩ / Σ cos θ dΩ over the grid in front of the surface; horizon band
 * ratio R_hor the same over the rows below HORIZON_DEG. The diffuse on the Perez sky is then as EnergyPlus's
 * AnisoSkyMult (SolarShading.cc): DHI·max(0, (1 + cos β)/2·(1 − F1)·R_iso + F1·cs·f_beam + F2·sin β·R_hor), the
 * circumsolar part shaded as beam; on the isotropic sky DHI·(1 + cos β)/2·R_iso. Ground-reflected solar is not shaded
 * (EnergyPlus without reflections, the referee). The face's sky long-wave view is × R_iso, the rest seeing the ground at
 * the air's temperature (EnergyPlus multiplies ViewFactorSkyIR by its sky shading ratio).
 */
import type { ModelDocument } from '../schema/model'
import { perezF, solarOnSurface, sunTrack, type SolarOptions } from './solar'
import type { SurfaceIrradiance, Weather } from './types'
import type { OutsideFace } from './outsideConvection'

export const OBSTRUCTION_METHOD =
  'Overshading: NZA Sim ray trace of the neighbouring blocks, trees and (when stated) the building\'s own zones, sunlit fraction by sun position on a 3° sky grid; sky diffuse and sky long-wave by sky view (EnergyPlus\'s Perez split). The document does not give where a window sits along its wall, so each window is taken as spread along its whole wall edge and gets the wall\'s shading: this was the largest difference from EnergyPlus in the referee (an L-shaped building shading itself: the main room\'s cooling fell 639 kWh here against 328 kWh in EnergyPlus, with the window drawn as a centred strip) (Brief 136)'
export const GRID_DEG = 3
export const HORIZON_DEG = 6
const NALT = 90 / GRID_DEG + 1
const NAZ = 360 / GRID_DEG
const DEG = Math.PI / 180
const OUT = 0.001  // m: samples sit this far out from the face, so the face's own zone is behind them
const BIG_TAN = 1e7

type XY = [number, number]

export class ObstructionError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`); this.name = 'ObstructionError' }
}

/** An extruded solid: a zone, a neighbouring block, or a tree's crown. */
export interface Prism {
  id: string
  kind: 'zone' | 'block' | 'tree'
  ring: XY[]
  zb: number
  zt: number
  /** Tree index into the document's trees (transmittance by month); −1 for opaque solids. */
  tree: number
  cx: number; cy: number; r: number
}

/** Wall: vertical lines (columns) from (x, y), each with the heights that are outside; roof: points at z. */
interface Samples {
  key: string
  kind: 'wall' | 'roof'
  x: number[]; y: number[]
  /** A wall group's outward azimuth, degrees (null for roofs). */
  facing: number | null
  /** wall: exterior height intervals per column, flat [lo, hi, lo, hi…]; roof: [z]. */
  ext: number[][]
  weight: number[]
}

/** Where a surface sits, for the EnergyPlus translator's copies of the obstructions (Part 3). */
export type Anchor =
  | { kind: 'wall'; a: XY; dir: XY; s_mid: number; z0: number; z1: number; edges: number }
  | { kind: 'roof'; cx: number; cy: number; z: number }

export interface ObstructionSurfaceResult {
  surface_id: string; zone_id: string; kind: string; azimuth_deg: number | null; tilt_deg: number; area_m2: number
  /** The year's beam on the surface, obstructed ÷ open (1 with no sun on it). */
  beam_sunlit_fraction: number
  /** Isotropic sky view ratio (hour-weighted over the year when trees change with the season). */
  sky_view_ratio: number
  open_beam_kwh_m2: number
  beam_kwh_m2: number
}

export interface ObstructionResults {
  method: string
  grid: string
  ms: number
  self_shading: boolean
  blocks: number
  trees: { id: string; label: string | null; transmittance_summer: number; transmittance_winter: number; source: 'stated' }[]
  surfaces: ObstructionSurfaceResult[]
  /** By facade (azimuth, every zone) and roofs: area-weighted beam sunlit share and sky view. */
  facades: { facade: string; azimuth_deg: number | null; area_m2: number; beam_sunlit_pct: number; sky_view_pct: number }[]
  not_placed: { path: string; what: string }[]
}

// ─── plane geometry ──────────────────────────────────────────────────────────────────────────

const signedArea = (r: XY[]) => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0) / 2
const ccw = (r: XY[]): XY[] => (signedArea(r) < 0 ? [...r].reverse() : r)

export function pointInRing(x: number, y: number, r: XY[]): boolean {
  let inside = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function prismOf(id: string, kind: Prism['kind'], ring: XY[], zb: number, zt: number, tree = -1): Prism {
  const r = ccw(ring)
  let cx = 0, cy = 0
  for (const p of r) { cx += p[0]; cy += p[1] }
  cx /= r.length; cy /= r.length
  const rad = Math.max(...r.map((p) => Math.hypot(p[0] - cx, p[1] - cy)))
  return { id, kind, ring: r, zb, zt, tree, cx, cy, r: rad + 1e-6 }
}

/**
 * The plan intervals [d_in, d_out] of the ray from (px, py) along (ux, uy) inside a prism's ring, into `out` (flat),
 * returning how many values were added. The bounding circle is checked first; `inside` says whether (px, py) is in
 * the ring.
 */
const dsBuf: number[] = []
function rayIntervals(px: number, py: number, ux: number, uy: number, P: Prism, inside: boolean, out: number[]): number {
  const wx = P.cx - px, wy = P.cy - py
  const t = wx * ux + wy * uy
  if (t < -P.r && !inside) return 0
  if (Math.abs(ux * wy - uy * wx) > P.r) return 0
  const ds = dsBuf
  ds.length = 0
  const r = P.ring, n = r.length
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n]
    const ex = b[0] - a[0], ey = b[1] - a[1]
    const den = ux * ey - uy * ex
    if (Math.abs(den) < 1e-12) continue
    const ax = a[0] - px, ay = a[1] - py
    const d = (ax * ey - ay * ex) / den
    const s = (ax * uy - ay * ux) / den
    if (s >= 0 && s < 1 && d > 1e-9) {
      let j = ds.length
      ds.push(d)
      while (j > 0 && ds[j - 1] > d) { ds[j] = ds[j - 1]; j-- }
      ds[j] = d
    }
  }
  const start = out.length
  if (inside) out.push(0)
  for (let i = 0; i < ds.length; i++) out.push(ds[i])
  if ((out.length - start) % 2 === 1) out.pop()  // a grazing touch at a vertex: drop the unpaired crossing
  return out.length - start
}

// ─── the document's geometry ─────────────────────────────────────────────────────────────────

export interface SiteGeometry {
  key: string
  prisms: Prism[]
  /** Per surface index: its sample group key, or null (not exposed to the sun, or not placed). */
  sampleOf: (string | null)[]
  samples: Map<string, Samples>
  anchors: (Anchor | null)[]
  not_placed: { path: string; what: string }[]
  zoneZ: { z0: number; z1: number }[]
}

const geoCache = new WeakMap<ModelDocument, SiteGeometry>()

/** The zones' bottom and top heights, m: z0 is the sum of the storey heights below the zone's floor (negative below ground for a basement floor). */
export function zoneHeights(doc: ModelDocument): { z0: number; z1: number }[] {
  const storey = new Map<number, number>()
  for (const z of doc.zones) {
    if (z.conditioning === 'unconditioned') continue
    storey.set(z.floor, Math.min(storey.get(z.floor) ?? Infinity, z.height_m))
  }
  return doc.zones.map((z) => {
    let z0 = 0
    for (let f = 0; f < z.floor; f++) z0 += storey.get(f) ?? z.height_m
    for (let f = z.floor; f < 0; f++) z0 -= storey.get(f) ?? z.height_m  // a basement (negative floor) sits below ground
    return { z0, z1: z0 + z.height_m * z.storeys }
  })
}

/** The zones, neighbouring blocks and trees as prisms, and where each outside surface sits on them. */
/** What the geometry depends on, as a key, so documents that differ only elsewhere (the run's what-ifs) share tables. */
function geometryKey(doc: ModelDocument): string {
  return JSON.stringify([
    doc.building.orientation_deg, doc.obstructions ?? null,
    doc.zones.map((z) => [z.id, z.polygon, z.floor, z.storeys, z.height_m, z.conditioning]),
    doc.surfaces.map((s) => [s.id, s.kind, s.zone_a, s.zone_b, s.azimuth_deg, s.tilt_deg]),
  ])
}
const geoByKey = new Map<string, SiteGeometry>()
const tableByKey = new Map<string, Float64Array[]>()
const remember = <T>(m: Map<string, T>, k: string, v: T) => { m.set(k, v); if (m.size > 32) m.delete(m.keys().next().value as string) }

export function siteGeometry(doc: ModelDocument): SiteGeometry {
  const hit = geoCache.get(doc)
  if (hit) return hit
  const gk = geometryKey(doc)
  const known = geoByKey.get(gk)
  if (known) { geoCache.set(doc, known); return known }
  const ob = doc.obstructions
  const th = (doc.building.orientation_deg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th)
  const turn = ([x, y]: XY): XY => [x * c + y * s, -x * s + y * c]
  const zz = zoneHeights(doc)
  const zonePrisms = doc.zones.map((z, i) => prismOf(z.id, 'zone', z.polygon.map((p) => turn(p as XY)), zz[i].z0, zz[i].z1))
  const prisms: Prism[] = [...(ob?.self_shading ? zonePrisms : [])]
  ob?.blocks.forEach((b) => prisms.push(prismOf(b.id, 'block', b.footprint as XY[], b.bottom_m, b.top_m)))
  ob?.trees.forEach((t, k) => prisms.push(prismOf(t.id, 'tree', t.footprint as XY[], t.bottom_m, t.top_m, k)))

  const zIndex = new Map(doc.zones.map((z, i) => [z.id, i]))
  const samples = new Map<string, Samples>()
  const anchors: (Anchor | null)[] = doc.surfaces.map(() => null)
  const sampleOf: (string | null)[] = doc.surfaces.map(() => null)
  const not_placed: SiteGeometry['not_placed'] = []
  const azOf = (ax: number, ay: number, bx: number, by: number) => ((Math.atan2(by - ay, -(bx - ax)) / DEG) % 360 + 360) % 360
  const angDiff = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d }

  const wallGroup = (zi: number, az: number): { smp: Samples; anchor: Anchor } | null => {
    const key = `w|${zi}|${az.toFixed(3)}`
    const P = zonePrisms[zi]
    const r = P.ring, n = r.length
    const smp: Samples = { key, kind: 'wall', facing: az, x: [], y: [], ext: [], weight: [] }
    let best: { a: XY; dir: XY; s0: number; s1: number; len: number } | null = null
    let edges = 0
    for (let i = 0; i < n; i++) {
      const a = r[i], b = r[(i + 1) % n]
      const L = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (L < 1e-6 || angDiff(azOf(a[0], a[1], b[0], b[1]), az) > 1) continue
      const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L
      const nx = uy, ny = -ux  // outward, right-hand of a counterclockwise ring
      const m = Math.max(4, Math.min(24, Math.ceil(L / 0.5)))
      let s0 = Infinity, s1 = -Infinity, got = false
      for (let k = 0; k < m; k++) {
        const t = ((k + 0.5) / m) * L
        const px = a[0] + ux * t + nx * OUT, py = a[1] + uy * t + ny * OUT
        // The heights at which this column is against another zone are not outside.
        let ext = [P.zb, P.zt]
        for (let j = 0; j < zonePrisms.length; j++) {
          if (j === zi) continue
          const Q = zonePrisms[j]
          if (Q.zt <= P.zb + 1e-6 || Q.zb >= P.zt - 1e-6 || !pointInRing(px, py, Q.ring)) continue
          const next: number[] = []
          for (let e = 0; e < ext.length; e += 2) {
            const lo = ext[e], hi = ext[e + 1]
            if (Q.zb > lo) next.push(lo, Math.min(hi, Q.zb))
            if (Q.zt < hi) next.push(Math.max(lo, Q.zt), hi)
          }
          ext = []
          for (let e = 0; e < next.length; e += 2) if (next[e + 1] - next[e] > 1e-6) ext.push(next[e], next[e + 1])
        }
        let len = 0
        for (let e = 0; e < ext.length; e += 2) len += ext[e + 1] - ext[e]
        if (len <= 1e-6) continue
        smp.x.push(px); smp.y.push(py); smp.ext.push(ext); smp.weight.push((L / m) * len)
        s0 = Math.min(s0, t - L / m / 2); s1 = Math.max(s1, t + L / m / 2); got = true
      }
      if (got) {
        edges++
        if (!best || s1 - s0 > best.len) best = { a, dir: [ux, uy], s0, s1, len: s1 - s0 }
      }
    }
    if (!best) return null
    return { smp, anchor: { kind: 'wall', a: best.a, dir: best.dir, s_mid: (best.s0 + best.s1) / 2, z0: P.zb, z1: P.zt, edges } }
  }

  const roofGroup = (zi: number): { smp: Samples; anchor: Anchor } | null => {
    const key = `r|${zi}`
    const P = zonePrisms[zi]
    const xs = P.ring.map((p) => p[0]), ys = P.ring.map((p) => p[1])
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const step = Math.max(0.5, Math.max(x1 - x0, y1 - y0) / 10)
    const smp: Samples = { key, kind: 'roof', facing: null, x: [], y: [], ext: [], weight: [] }
    const z = P.zt + OUT
    let cx = 0, cy = 0
    for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) {
      if (!pointInRing(x, y, P.ring)) continue
      if (zonePrisms.some((Q, j) => j !== zi && Q.zb <= P.zt + 1e-6 && Q.zt > P.zt + 1e-6 && pointInRing(x, y, Q.ring))) continue
      smp.x.push(x); smp.y.push(y); smp.ext.push([z]); smp.weight.push(1); cx += x; cy += y
    }
    if (!smp.x.length) return null
    return { smp, anchor: { kind: 'roof', cx: cx / smp.x.length, cy: cy / smp.x.length, z: P.zt } }
  }

  const groups = new Map<string, { smp: Samples; anchor: Anchor } | null>()
  doc.surfaces.forEach((sf, i) => {
    if (sf.zone_b !== 'outside' || !(sf.kind === 'wall' || sf.kind === 'roof' || sf.kind === 'glazing')) return
    if (sf.tilt_deg > 120) return  // faces down: no sun reaches it in this model
    const zi = zIndex.get(sf.zone_a)
    if (zi === undefined) return
    const wall = sf.tilt_deg > 60
    if (wall && sf.azimuth_deg == null) { not_placed.push({ path: `surfaces[${i}]`, what: `"${sf.id}" has no azimuth to place it by` }); return }
    const gk = wall ? `w|${zi}|${(sf.azimuth_deg as number).toFixed(3)}` : `r|${zi}`
    if (!groups.has(gk)) groups.set(gk, wall ? wallGroup(zi, sf.azimuth_deg as number) : roofGroup(zi))
    const g = groups.get(gk)!
    if (!g) {
      not_placed.push({ path: `surfaces[${i}]`, what: wall ? `"${sf.id}": no outside edge of its zone's outline faces ${sf.azimuth_deg}°; it keeps the open sky` : `"${sf.id}": its zone's outline has no uncovered roof; it keeps the open sky` })
      return
    }
    samples.set(g.smp.key, g.smp)
    sampleOf[i] = g.smp.key
    anchors[i] = g.anchor
  })
  const geo = { key: gk, prisms, sampleOf, samples, anchors, not_placed, zoneZ: zz }
  geoCache.set(doc, geo)
  remember(geoByKey, gk, geo)
  return geo
}

// ─── sunlit fraction ─────────────────────────────────────────────────────────────────────────

/**
 * The sunlit share of a sample group seen along one direction, from per-sample plan intervals already worked out for the
 * direction's azimuth. `tau` is each tree's transmittance (by tree index).
 */
const LO: number[] = [], HI: number[] = [], TR: number[] = [], BP: number[] = []
function sunlitAt(smp: Samples, hits: number[][], hitPrism: number[][], prisms: Prism[], tanA: number, tau: ArrayLike<number>): number {
  let lit = 0, tot = 0
  const lo = LO, hi = HI, tr = TR
  for (let k = 0; k < smp.x.length; k++) {
    const w = smp.weight[k]
    tot += w
    const Hk = hits[k], PI = hitPrism[k]
    if (!PI.length) { lit += w; continue }
    lo.length = 0; hi.length = 0; tr.length = 0
    let opaque = true
    for (let m = 0; m < PI.length; m++) {
      const P = prisms[PI[m]]
      const a = P.zb - Hk[2 * m + 1] * tanA, b = P.zt - Hk[2 * m] * tanA
      if (b <= a) continue
      // insertion by lower end
      let j = lo.length
      lo.push(a); hi.push(b); tr.push(P.tree < 0 ? 0 : tau[P.tree])
      while (j > 0 && lo[j - 1] > a) { lo[j] = lo[j - 1]; hi[j] = hi[j - 1]; tr[j] = tr[j - 1]; j-- }
      lo[j] = a; hi[j] = b; tr[j] = P.tree < 0 ? 0 : tau[P.tree]
      if (tr[j] !== 0) opaque = false
    }
    const ext = smp.ext[k]
    if (smp.kind === 'roof') {
      const z = ext[0]
      let f = 1
      for (let m = 0; m < lo.length && f > 0; m++) if (z >= lo[m] && z <= hi[m]) f *= tr[m]
      lit += w * f
      continue
    }
    if (!lo.length) { lit += w; continue }
    let len = 0
    for (let e = 0; e < ext.length; e += 2) len += ext[e + 1] - ext[e]
    if (opaque) {
      // Outside length covered by the union of the (sorted) shadow intervals.
      let covered = 0
      for (let e = 0; e < ext.length; e += 2) {
        const e0 = ext[e], e1 = ext[e + 1]
        let cur = e0
        for (let m = 0; m < lo.length; m++) {
          const a = Math.max(lo[m], cur), b = Math.min(hi[m], e1)
          if (b > a) { covered += b - a; cur = b }
        }
      }
      lit += len > 0 ? w * (1 - covered / len) : w
      continue
    }
    // ∫ over the outside heights of Π τ, piecewise between breakpoints.
    const bp = BP
    bp.length = 0
    for (let e = 0; e < ext.length; e++) bp.push(ext[e])
    for (let m = 0; m < lo.length; m++) bp.push(lo[m], hi[m])
    bp.sort((p, q) => p - q)
    let got = 0
    for (let j = 0; j + 1 < bp.length; j++) {
      const z0 = bp[j], z1 = bp[j + 1]
      if (z1 - z0 <= 1e-12) continue
      const zm = (z0 + z1) / 2
      let inExt = false
      for (let e = 0; e < ext.length; e += 2) if (zm > ext[e] && zm < ext[e + 1]) { inExt = true; break }
      if (!inExt) continue
      let f = 1
      for (let m = 0; m < lo.length && f > 0; m++) if (zm > lo[m] && zm < hi[m]) f *= tr[m]
      got += (z1 - z0) * f
    }
    lit += len > 0 ? (w * got) / len : w
  }
  return tot > 0 ? lit / tot : 1
}

/** Whether each sample is inside each prism's plan ring (does not depend on the direction). */
const insideCache = new WeakMap<Samples, Uint8Array>()
function insideOf(smp: Samples, prisms: Prism[]): Uint8Array {
  let v = insideCache.get(smp)
  if (v && v.length === smp.x.length * prisms.length) return v
  v = new Uint8Array(smp.x.length * prisms.length)
  for (let k = 0; k < smp.x.length; k++) for (let p = 0; p < prisms.length; p++) v[k * prisms.length + p] = pointInRing(smp.x[k], smp.y[k], prisms[p].ring) ? 1 : 0
  insideCache.set(smp, v)
  return v
}

/** Per-sample plan intervals along one azimuth (radians from north, clockwise). */
function planHits(smp: Samples, prisms: Prism[], az: number): { hits: number[][]; hitPrism: number[][] } {
  const ux = Math.sin(az), uy = Math.cos(az)
  const ins = insideOf(smp, prisms)
  const hits: number[][] = [], hitPrism: number[][] = []
  const tmp: number[] = []
  for (let k = 0; k < smp.x.length; k++) {
    const H: number[] = [], PI: number[] = []
    const zLow = smp.ext[k][0]  // the sample's lowest height: a prism no higher cannot shade it (rays rise)
    for (let p = 0; p < prisms.length; p++) {
      if (prisms[p].zt <= zLow) continue
      tmp.length = 0
      const n = rayIntervals(smp.x[k], smp.y[k], ux, uy, prisms[p], ins[k * prisms.length + p] === 1, tmp)
      for (let j = 0; j < n; j += 2) { H.push(tmp[j], tmp[j + 1]); PI.push(p) }
    }
    hits.push(H); hitPrism.push(PI)
  }
  return { hits, hitPrism }
}

/**
 * The sunlit fraction of a sample group at one sun direction, worked out directly (no table): the hand-calculation
 * tests read it. Altitude and azimuth in degrees (azimuth from north, clockwise).
 */
export function sunlitFraction(geo: SiteGeometry, key: string, altDeg: number, azDeg: number, tau: ArrayLike<number> = []): number {
  const smp = geo.samples.get(key)
  if (!smp) throw new ObstructionError(`no sample group "${key}"`, 'obstructions')
  const { hits, hitPrism } = planHits(smp, geo.prisms, azDeg * DEG)
  return sunlitAt(smp, hits, hitPrism, geo.prisms, altDeg >= 90 ? BIG_TAN : Math.tan(altDeg * DEG), tau)
}

/** The table of sunlit fractions on the sky grid, [alt row × NAZ + az column]. */
export function sunlitTable(geo: SiteGeometry, key: string, tau: ArrayLike<number> = []): Float64Array {
  const smp = geo.samples.get(key)!
  const t = new Float64Array(NALT * NAZ).fill(1)
  const tans = Array.from({ length: NALT }, (_, a) => (a === NALT - 1 ? BIG_TAN : Math.tan(a * GRID_DEG * DEG)))
  for (let j = 0; j < NAZ; j++) {
    // A wall group's nodes more than a grid step behind it are never read (interpolation and sky use the front only).
    if (smp.facing != null) { const d = Math.abs((((j * GRID_DEG - smp.facing) % 360) + 540) % 360 - 180); if (d > 90 + GRID_DEG) continue }
    const { hits, hitPrism } = planHits(smp, geo.prisms, j * GRID_DEG * DEG)
    for (let a = 0; a < NALT; a++) t[a * NAZ + j] = sunlitAt(smp, hits, hitPrism, geo.prisms, tans[a], tau)
  }
  return t
}

/** cos θ of each grid node on a surface (azimuth, tilt in degrees). */
function nodeCos(azDeg: number, tiltDeg: number): Float64Array {
  const c = new Float64Array(NALT * NAZ)
  const cb = Math.cos(tiltDeg * DEG), sb = Math.sin(tiltDeg * DEG), gs = azDeg * DEG
  for (let a = 0; a < NALT; a++) {
    const al = a * GRID_DEG * DEG, sa = Math.sin(al), ca = Math.cos(al)
    for (let j = 0; j < NAZ; j++) c[a * NAZ + j] = sa * cb + ca * sb * Math.cos(j * GRID_DEG * DEG - gs)
  }
  return c
}

/** Sky ratios of a table for a surface: isotropic over the whole sky in front, and the horizon band below HORIZON_DEG. */
export function skyRatios(table: Float64Array, azDeg: number, tiltDeg: number): { iso: number; horizon: number } {
  const cosN = nodeCos(azDeg, tiltDeg)
  let n = 0, d = 0, nh = 0, dh = 0
  for (let a = 0; a < NALT; a++) {
    const al = a * GRID_DEG
    // trapezoid in altitude; dΩ ∝ cos α dα dγ
    const wa = (a === 0 || a === NALT - 1 ? 0.5 : 1) * Math.cos(al * DEG)
    for (let j = 0; j < NAZ; j++) {
      const ct = cosN[a * NAZ + j]
      if (ct <= 0) continue
      const w = wa * ct
      n += w * table[a * NAZ + j]; d += w
      if (al < HORIZON_DEG) { nh += ct * table[a * NAZ + j]; dh += ct }
    }
  }
  return { iso: d > 0 ? n / d : 1, horizon: dh > 0 ? nh / dh : 1 }
}

/** Bilinear interpolation of a table at a sun position, over the nodes in front of the surface only. */
function interp(table: Float64Array, front: Float64Array, altDeg: number, azDeg: number): number {
  const fa = Math.min(NALT - 1 - 1e-9, Math.max(0, altDeg / GRID_DEG))
  const a0 = Math.floor(fa), ta = fa - a0
  let fz = (((azDeg % 360) + 360) % 360) / GRID_DEG
  if (fz >= NAZ) fz -= NAZ
  const j0 = Math.floor(fz), tz = fz - j0, j1 = (j0 + 1) % NAZ
  const nodes = [[a0, j0, (1 - ta) * (1 - tz)], [a0, j1, (1 - ta) * tz], [a0 + 1, j0, ta * (1 - tz)], [a0 + 1, j1, ta * tz]]
  let s = 0, w = 0
  for (const [a, j, k] of nodes) {
    if (k <= 0) continue
    const idx = a * NAZ + j
    if (front[idx] <= 1e-9) continue
    s += k * table[idx]; w += k
  }
  return w > 0 ? s / w : 1
}

/** A table's sunlit fraction at a sun position on a surface (azimuth, tilt), as the run interpolates it. */
export function tableAt(table: Float64Array, surfAzDeg: number, tiltDeg: number, altDeg: number, azDeg: number): number {
  return interp(table, nodeCos(surfAzDeg, tiltDeg), altDeg, azDeg)
}

// ─── the run's view ──────────────────────────────────────────────────────────────────────────

export interface SiteShading {
  /** A key naming what shades surface i (cache key part), or null when nothing does (the open sky's numbers are used). */
  key(i: number): string | null
  /** Surface i's irradiance with the obstructions, from its open-sky irradiance `base`; `base` itself when not shaded. */
  irradiance(i: number, base: SurfaceIrradiance): SurfaceIrradiance
  /** Surface i's isotropic sky view ratio (hour-weighted when trees change with the season); 1 when not shaded. */
  skyRatio(i: number): number
  results(): ObstructionResults
}

/** Brief 136: a face's outside long-wave view with obstructions: sky × R_iso, the rest to the ground (as EnergyPlus). */
export function obstructFace(f: OutsideFace, skyRatio: number): OutsideFace {
  if (skyRatio === 1) return f
  const fsky = f.view_sky + f.view_air
  const beta = fsky > 0 ? f.view_sky / fsky : 0
  const fs = fsky * skyRatio
  return { ...f, view_sky: fs * beta, view_air: fs * (1 - beta), view_ground: 1 - fs }
}

/** The tree transmittances in each month, and the distinct patterns (by key). */
function treePatterns(doc: ModelDocument): { month: number[]; taus: Float64Array[] } {
  const trees = doc.obstructions?.trees ?? []
  const keys: string[] = [], taus: Float64Array[] = [], month: number[] = []
  for (let m = 1; m <= 12; m++) {
    const tau = Float64Array.from(trees, (t) => (t.summer_months.includes(m) ? t.transmittance_summer : t.transmittance_winter))
    const k = Array.from(tau).join(',')
    let i = keys.indexOf(k)
    if (i < 0) { i = keys.length; keys.push(k); taus.push(tau) }
    month.push(i)
  }
  return { month, taus }
}

const shadingCache = new WeakMap<ModelDocument, Map<string, SiteShading>>()
let instances = 0

/**
 * Brief 136: the site's shading for a document, or null when the document states no obstructions (today's numbers:
 * the caller uses the open-sky irradiance unchanged).
 */
export function siteShading(doc: ModelDocument, weather: Weather, solar: SolarOptions): SiteShading | null {
  if (!doc.obstructions) return null
  const ck = `${solar.sun_day}|${solar.solar_time}|${solar.sky ?? 'isotropic'}|${solar.albedo}`
  let byOpt = shadingCache.get(doc)
  if (!byOpt) { byOpt = new Map(); shadingCache.set(doc, byOpt) }
  const was = byOpt.get(ck)
  if (was && (was as SiteShading & { weather: Weather }).weather === weather) return was
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const geo = siteGeometry(doc)
  const pats = treePatterns(doc)
  const hasCasters = geo.prisms.length > 0
  // Tables per sample group and tree pattern.
  const tables = new Map<string, Float64Array[]>()
  for (const key of geo.samples.keys()) {
    const tk = `${geo.key}|${key}|${pats.taus.map((t) => Array.from(t).join(',')).join(';')}`
    let ts = tableByKey.get(tk)
    if (!ts) { ts = pats.taus.map((tau) => sunlitTable(geo, key, tau)); remember(tableByKey, tk, ts) }
    tables.set(key, ts)
  }
  const H = weather.hours.count
  const track = sunTrack(weather, solar)
  const monthOf = weather.hours.month
  const hoursIn = pats.taus.map(() => 0)
  for (let h = 0; h < H; h++) hoursIn[pats.month[monthOf[h] - 1]]++
  const perez = solar.sky === 'perez'
  const cache = new Map<string, { irr: SurfaceIrradiance; iso: number; open: number; beam: number }>()
  const uid = ++instances  // keys are unique to this document's shading (caches outside are shared across documents)
  const surfKey = (i: number) => {
    const k = geo.sampleOf[i]
    if (!k || !hasCasters) return null
    const s = doc.surfaces[i]
    return `#${uid}|${k}|${s.azimuth_deg ?? 0}|${s.tilt_deg}`
  }
  const compute = (i: number, base: SurfaceIrradiance) => {
    const k = surfKey(i)!
    const hit = cache.get(k)
    if (hit) return hit
    const s = doc.surfaces[i]
    const az = s.azimuth_deg ?? 0, tilt = s.tilt_deg
    const tabs = tables.get(geo.sampleOf[i]!)!
    const front = nodeCos(az, tilt)
    const ratios = tabs.map((t) => skyRatios(t, az, tilt))
    const beta = tilt * DEG
    const cosB = Math.abs(Math.cos(beta)) < 1e-12 ? 0 : Math.cos(beta), sinB = Math.sin(beta)
    const skyVf = (1 + cosB) / 2
    const irr: SurfaceIrradiance = { direct: new Float64Array(H), diffuse: new Float64Array(H), reflected: base.reflected, total: new Float64Array(H), cos_incidence: base.cos_incidence }
    let open = 0, beam = 0
    for (let h = 0; h < H; h++) {
      const dh = weather.hours.diffuse_horizontal[h], dn = weather.hours.direct_normal[h]
      if (base.total[h] === 0 && base.direct[h] === 0 && base.diffuse[h] === 0) { irr.total[h] = base.total[h]; continue }
      const p = pats.month[monthOf[h] - 1]
      const R = ratios[p]
      let f = 1
      if (track.up[h]) {
        const alt = Math.asin(Math.min(1, track.sinAlt[h])) / DEG
        f = interp(tabs[p], front, alt, track.az[h] / DEG)
      }
      const direct = base.direct[h] * f
      let diffuse = dh * skyVf * R.iso
      if (perez && dh > 0 && track.up[h]) {
        const sinA = track.sinAlt[h]
        const [F1, F2] = perezF(sinA, dn, dh, weather.header.elevation)
        let cs = base.cos_incidence[h] / Math.max(0.0871557, sinA)
        if (cs > 0 && sinA < 0.0871557 && tilt < 2) cs = 1
        diffuse = Math.max(0, dh * (skyVf * (1 - F1) * R.iso + F1 * cs * f + F2 * sinB * R.horizon))
      }
      irr.direct[h] = direct
      irr.diffuse[h] = diffuse
      irr.total[h] = Math.max(0, direct + diffuse + base.reflected[h])
      open += base.direct[h]; beam += direct
    }
    let iso = 0
    ratios.forEach((r, p) => { iso += (r.iso * hoursIn[p]) / H })
    const v = { irr, iso, open, beam }
    cache.set(k, v)
    return v
  }
  const opened = new Map<string, SurfaceIrradiance>()
  const baseOf = (i: number) => {
    const s = doc.surfaces[i]
    const k = `${s.azimuth_deg ?? 0}|${s.tilt_deg}`
    let b = opened.get(k)
    if (!b) { b = solarOnSurface(weather, s.azimuth_deg ?? 0, s.tilt_deg, solar); opened.set(k, b) }
    return b
  }
  const build = { ms: 0 }
  const view: SiteShading & { weather: Weather } = {
    weather,
    key: surfKey,
    irradiance: (i, base) => (surfKey(i) ? compute(i, base).irr : base),
    skyRatio: (i) => (surfKey(i) ? compute(i, baseOf(i)).iso : 1),
    results: () => {
      const surfaces: ObstructionSurfaceResult[] = []
      doc.surfaces.forEach((s, i) => {
        if (!geo.sampleOf[i]) return
        const v = surfKey(i) ? compute(i, baseOf(i)) : null
        const open = v ? v.open : 0
        surfaces.push({
          surface_id: s.id, zone_id: s.zone_a, kind: s.kind, azimuth_deg: s.azimuth_deg, tilt_deg: s.tilt_deg, area_m2: s.area_m2,
          beam_sunlit_fraction: v && open > 0 ? v.beam / open : 1, sky_view_ratio: v ? v.iso : 1,
          open_beam_kwh_m2: open / 1000, beam_kwh_m2: (v ? v.beam : 0) / 1000,
        })
      })
      const groups = new Map<string, { facade: string; azimuth_deg: number | null; a: number; open: number; beam: number; sky: number }>()
      for (const r of surfaces) {
        const roof = r.tilt_deg <= 60
        const az = roof ? null : Math.round(r.azimuth_deg ?? 0)
        const k = roof ? 'roofs' : `${az}`
        const g = groups.get(k) ?? { facade: roof ? 'Roofs' : `${compass(az!)} (${az}°)`, azimuth_deg: az, a: 0, open: 0, beam: 0, sky: 0 }
        g.a += r.area_m2; g.open += r.area_m2 * r.open_beam_kwh_m2; g.beam += r.area_m2 * r.beam_kwh_m2; g.sky += r.area_m2 * r.sky_view_ratio
        groups.set(k, g)
      }
      const facades = [...groups.values()].sort((p, q) => (p.azimuth_deg ?? 999) - (q.azimuth_deg ?? 999)).map((g) => ({
        facade: g.facade, azimuth_deg: g.azimuth_deg, area_m2: g.a,
        beam_sunlit_pct: g.open > 0 ? (100 * g.beam) / g.open : 100, sky_view_pct: g.a > 0 ? (100 * g.sky) / g.a : 100,
      }))
      return {
        method: OBSTRUCTION_METHOD, grid: `${GRID_DEG}° altitude × ${GRID_DEG}° azimuth sky grid, bilinear by sun position; walls sampled every ~0.5 m (exact in height), roofs on a ~10 × 10 grid`,
        ms: build.ms, self_shading: doc.obstructions!.self_shading, blocks: doc.obstructions!.blocks.length,
        trees: doc.obstructions!.trees.map((t) => ({ id: t.id, label: t.label ?? null, transmittance_summer: t.transmittance_summer, transmittance_winter: t.transmittance_winter, source: 'stated' as const })),
        surfaces, facades, not_placed: geo.not_placed,
      }
    },
  }
  build.ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0
  byOpt.set(ck, view)
  return view
}

function compass(az: number): string {
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
  return pts[Math.round((((az % 360) + 360) % 360) / 22.5) % 16]
}

// ─── EnergyPlus copies (Brief 136 Part 3) ────────────────────────────────────────────────────

type V3 = [number, number, number]

/**
 * The translator draws each surface as a rectangle far from the others (the document holds no corners). For surface i,
 * drawn at `o` (lower left) with `right` and `up` and size w × h, this gives the obstructions moved so the rectangle sits
 * where the surface is: on its wall edge (centred on the outside part of its longest edge, from the zone's floor) or on
 * its roof (centred on the uncovered part). Faces that lie in the rectangle's plane or wholly behind it are left out
 * (they cannot shade it). Each face is counterclockwise seen from outside its prism.
 */
export function shadingCopies(geo: SiteGeometry, i: number, o: V3, right: V3, up: V3, w: number, h: number): { faces: V3[][]; kind: Prism['kind']; tree: number; id: string }[] {
  const an = geo.anchors[i]
  if (!an || !geo.prisms.length) return []
  let T: V3
  if (an.kind === 'wall') {
    const s0 = an.s_mid - w / 2
    T = [o[0] - (an.a[0] + an.dir[0] * s0), o[1] - (an.a[1] + an.dir[1] * s0), o[2] - an.z0]
  } else {
    const c: V3 = [o[0] + (right[0] * w + up[0] * h) / 2, o[1] + (right[1] * w + up[1] * h) / 2, o[2] + (right[2] * w + up[2] * h) / 2]
    T = [c[0] - an.cx, c[1] - an.cy, c[2] - an.z]
  }
  const n: V3 = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]]
  const front = (v: V3) => (v[0] - o[0]) * n[0] + (v[1] - o[1]) * n[1] + (v[2] - o[2]) * n[2]
  const out: { faces: V3[][]; kind: Prism['kind']; tree: number; id: string }[] = []
  for (const P of geo.prisms) {
    const r = P.ring
    const at = (p: XY, z: number): V3 => [p[0] + T[0], p[1] + T[1], z + T[2]]
    const faces: V3[][] = []
    for (let k = 0; k < r.length; k++) {
      const a = r[k], b = r[(k + 1) % r.length]
      faces.push([at(a, P.zt), at(a, P.zb), at(b, P.zb), at(b, P.zt)])
    }
    faces.push(r.map((p) => at(p, P.zt)))
    if (P.zb > 1e-6) faces.push([...r].reverse().map((p) => at(p, P.zb)))
    const kept = faces.filter((f) => f.some((v) => front(v) > 1e-3))
    if (kept.length) out.push({ faces: kept, kind: P.kind, tree: P.tree, id: P.id })
  }
  return out
}
