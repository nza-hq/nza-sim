/**
 * Brief 130: heat pump and chiller performance curves. A heating or cooling system that states `performance` turns
 * heat into electricity hour by hour at that hour's COP (EER) and has, each hour, the output its curve gives at that
 * hour's source and flow temperature (Brief 120's capacity, now hourly). A system without it is untouched: one fixed
 * `efficiency_metric` all year, as before.
 *
 * Sources and methods (each named in the result's labels, Rule 10):
 * - Rated points: as manufacturer data and BS EN 14511-2 test points (A7/W35, A2/W35, A−7/W35, A7/W55, …): COP and heat
 *   output at a source temperature and a flow (leaving water) temperature; a full grid, interpolated bilinearly in the
 *   two (linearly in one when the table has one value of the other). Outside the table each axis is held at the table's
 *   edge; the hours in which it was are counted (`outside`).
 * - Library: Ruhnau, Hirth & Praktiknjo (2019), "Time series of heat demand and heat pump efficiency for energy system
 *   modeling", Scientific Data 6:189, quadratic fits of COP on ΔT = flow − source to manufacturer data (Stiebel Eltron
 *   planning manual, EN 14511 points): ASHP 6.08 − 0.09ΔT + 0.0005ΔT², GSHP 10.29 − 0.21ΔT + 0.0012ΔT², WSHP 9.97 −
 *   0.20ΔT + 0.0012ΔT², with the paper's minimum ΔT of 15 K. The paper also multiplies by a constant 0.85 to match field
 *   measurements (Günther et al., Fraunhofer ISE), attributed to real-world losses; it is not applied here, because only
 *   cycling (BS EN 14825 Cd) and pumps (Brief 114) are counted, and other field losses are not: so the library curve's
 *   seasonal COP can be above a stated or measured SCOP, and the result says so. COP only: the output is capacity_kw.
 * - Defrost: BS EN 14511 rated points at A2 and below are integrated over the defrost cycle, so a table of such points
 *   (and a fit to them) includes defrost. Nothing is added.
 * - Part load: BS EN 14825 (bin method; Regulation (EU) 813/2013 for water, 206/2012 for air conditioners). PLR = the
 *   hour's output ÷ its capacity. At or above the minimum modulation ratio the curve's COP holds (no improvement at part
 *   load is modelled). Below it the unit cycles, CR = PLR ÷ min_modulation_ratio:
 *     water (air-to-water, water-to-water, chillers): COP × CR / (Cd·CR + 1 − Cd), default Cd 0.9;
 *     air (air-to-air, VRF, split):                    COP × (1 − Cd·(1 − CR)),    default Cd 0.25.
 * - Flow temperature: weather compensation (`flow_curve`, linear between two outdoor points, held outside them), else
 *   the system's design_flow_c. Air delivery: the table's one indoor rating temperature.
 * - Source temperature: the weather's dry bulb (air), or the stated brine / water temperature (ground).
 * - Chiller (cooling): EER and cooling output by outdoor dry bulb, linear, held outside the table; same part load.
 *
 * Out of scope (stated in the brief): part-load gains of inverter units inside their range, and the hot water a heat pump
 * heats first (converted at the hot water system's own efficiency). A short wet heat pump's COP is read at the run's
 * lowered flow (Brief 120 P2b; curveFuel's flow_h); its output stays at the stated flow.
 */
import type { ModelDocument } from '../schema/model'
import type { Weather } from './types'

export interface CurveIssue { path: string; message: string }

/** BS EN 14825's default degradation coefficients (Regulation (EU) 813/2013 Annex I def. 44; 206/2012). */
export const EN14825_CD = { water: 0.9, air: 0.25 } as const

/** Ruhnau et al. (2019) Sci Data 6:189, Table/eq. 6: COP = a + b·ΔT + c·ΔT², ΔT ≥ 15 K. */
export const RUHNAU_2019 = {
  ruhnau2019_ashp: { a: 6.08, b: -0.09, c: 0.0005, source: 'ambient_air', name: 'air source' },
  ruhnau2019_gshp: { a: 10.29, b: -0.21, c: 0.0012, source: 'ambient_ground', name: 'ground source' },
  ruhnau2019_wshp: { a: 9.97, b: -0.2, c: 0.0012, source: 'ambient_ground', name: 'water source' },
} as const
export const RUHNAU_MIN_DT_K = 15

export interface ResolvedCurve {
  id: string
  kind: 'heat_pump' | 'chiller'
  /** The method, in words, with its source: shown wherever the curve's numbers are (Rule 10). */
  method: string
  /** What else the result assumes, in words. */
  assumes: string[]
  /** Each hour's full-output COP (EER) at that hour's source and flow temperature. */
  cop: Float64Array
  /** Each hour's output, W: from the points; null when the output is the fixed capacity_kw (library curve). */
  cap_w: Float64Array | null
  /** The fixed output, W, of a library curve; null with points. */
  cap_const_w: number | null
  /** 1 in an hour whose source or flow temperature was outside the table (held at its edge), or ΔT below 15 K (library). */
  outside: Uint8Array
  /** The full-output COP in hour h at flow temperature `flow_c` (a heat pump's water falling when it is short). */
  cop_at: (h: number, flow_c: number) => number
  /** Each hour's flow temperature, °C (heat pumps), or null (chillers). */
  flow_c: Float64Array | null
  source_c: Float64Array
  min_modulation_ratio: number
  cd: number
  cd_from: 'stated' | 'BS EN 14825 default'
  delivers_to: 'water' | 'air'
}

export type CurveAnswer = { ok: true; curve: ResolvedCurve } | { ok: false; issues: CurveIssue[] }

/** Index and weight of x on sorted axis v (held at the ends). */
function locate(v: readonly number[], x: number): { i: number; t: number; out: boolean } {
  const n = v.length
  if (n === 1) return { i: 0, t: 0, out: x !== v[0] }
  if (x <= v[0]) return { i: 0, t: 0, out: x < v[0] }
  if (x >= v[n - 1]) return { i: n - 2, t: 1, out: x > v[n - 1] }
  let i = 0
  while (x > v[i + 1]) i++
  return { i, t: (x - v[i]) / (v[i + 1] - v[i]), out: false }
}

/** A full grid of values over (x axis, y axis), interpolated bilinearly, held at the edges. */
export function bilinear(xs: readonly number[], ys: readonly number[], grid: readonly (readonly number[])[], x: number, y: number): { v: number; out: boolean } {
  const a = locate(xs, x), b = locate(ys, y)
  const at = (i: number, j: number) => grid[Math.min(i, xs.length - 1)][Math.min(j, ys.length - 1)]
  const i1 = xs.length > 1 ? a.i + 1 : a.i, j1 = ys.length > 1 ? b.i + 1 : b.i
  const v0 = at(a.i, b.i) * (1 - b.t) + at(a.i, j1) * b.t
  const v1 = at(i1, b.i) * (1 - b.t) + at(i1, j1) * b.t
  return { v: v0 * (1 - a.t) + v1 * a.t, out: a.out || b.out }
}

/** BS EN 14825 part-load factor on the full-output COP: 1 at or above the minimum modulation ratio. */
export function partLoadFactor(plr: number, rmin: number, cd: number, deliversTo: 'water' | 'air'): number {
  if (!(plr < rmin)) return 1
  const cr = plr / rmin
  return deliversTo === 'water' ? cr / (cd * cr + 1 - cd) : 1 - cd * (1 - cr)
}

/** Weather compensation: flow temperature linear between two outdoor points, held at the end values outside them. */
export function compensatedFlow(fc: { outdoor_lo_c: number; flow_at_lo_c: number; outdoor_hi_c: number; flow_at_hi_c: number }, te: number): number {
  if (te <= fc.outdoor_lo_c) return fc.flow_at_lo_c
  if (te >= fc.outdoor_hi_c) return fc.flow_at_hi_c
  return fc.flow_at_lo_c + ((te - fc.outdoor_lo_c) / (fc.outdoor_hi_c - fc.outdoor_lo_c)) * (fc.flow_at_hi_c - fc.flow_at_lo_c)
}

export function ruhnauCop(lib: keyof typeof RUHNAU_2019, flowC: number, sourceC: number): { v: number; out: boolean } {
  const k = RUHNAU_2019[lib]
  const raw = flowC - sourceC
  const dt = Math.max(RUHNAU_MIN_DT_K, raw)
  return { v: k.a + k.b * dt + k.c * dt * dt, out: raw < RUHNAU_MIN_DT_K }
}

const uniqSorted = (a: number[]) => [...new Set(a)].sort((x, y) => x - y)

/** Read and check system_groups[gi].performance against the document and the weather's hours. */
export function resolveCurve(doc: ModelDocument, gi: number, hours: Weather['hours']): CurveAnswer {
  const g = doc.system_groups[gi]
  const pf = g.performance!
  const p = `system_groups[${gi}].performance`
  const issues: CurveIssue[] = []
  const bad = (path: string, message: string) => issues.push({ path, message })
  const H = hours.count
  if (g.service !== 'heating' && g.service !== 'cooling') bad(p, `a ${g.service} system has no heat pump or chiller curve; leave empty`)
  else if (pf.kind === 'heat_pump' && g.service !== 'heating') bad(`${p}.kind`, 'a heat pump curve is for a heating system (a chiller curve for cooling)')
  else if (pf.kind === 'chiller' && g.service !== 'cooling') bad(`${p}.kind`, 'a chiller curve is for a cooling system (a heat pump curve for heating)')
  if (!(pf.min_modulation_ratio > 0 && pf.min_modulation_ratio <= 1)) bad(`${p}.min_modulation_ratio`, 'must be above 0 and at most 1 (1: on/off)')
  if (pf.cd != null && !(pf.cd >= 0 && pf.cd <= 1)) bad(`${p}.cd`, 'must be 0 to 1')
  const cd = pf.cd ?? EN14825_CD[pf.delivers_to]
  const cdFrom = pf.cd != null ? 'stated' as const : 'BS EN 14825 default' as const
  const plText = `part load: BS EN 14825 cycling below ${+(pf.min_modulation_ratio * 100).toFixed(1)} % of the hour's output, ${pf.delivers_to === 'water' ? 'COP × CR/(Cd·CR + 1 − Cd)' : 'COP × (1 − Cd·(1 − CR))'}, Cd ${cd}${cdFrom === 'stated' ? ' (stated)' : ` (BS EN 14825 default for ${pf.delivers_to === 'water' ? 'water-based units' : 'air-to-air units'})`}; no part-load improvement above it`
  const cop = new Float64Array(H)
  const outside = new Uint8Array(H)
  const source_c = new Float64Array(H)
  let flow_c: Float64Array | null = null
  let cap_w: Float64Array | null = null
  let cap_const_w: number | null = null
  let method = ''
  const assumes: string[] = [plText]

  if (pf.kind === 'chiller') {
    if (g.capacity_kw != null) bad(`system_groups[${gi}].capacity_kw`, 'the chiller curve\'s points state its output at each outdoor temperature; leave empty')
    const pts = pf.points
    pts.forEach((q, k) => {
      if (!(q.eer > 0)) bad(`${p}.points[${k}].eer`, 'must be above 0')
      if (!(q.capacity_kw > 0)) bad(`${p}.points[${k}].capacity_kw`, 'must be above 0 (kW)')
    })
    const xs = uniqSorted(pts.map((q) => q.outdoor_c))
    if (xs.length !== pts.length) bad(`${p}.points`, 'an outdoor temperature is given twice')
    if (issues.length) return { ok: false, issues }
    const by = (x: number) => pts.find((q) => q.outdoor_c === x)!
    const eerG = xs.map((x) => [by(x).eer]), capG = xs.map((x) => [by(x).capacity_kw * 1000])
    cap_w = new Float64Array(H)
    for (let h = 0; h < H; h++) {
      const te = hours.dry_bulb[h]
      source_c[h] = te
      const e = bilinear(xs, [0], eerG, te, 0), c = bilinear(xs, [0], capG, te, 0)
      cop[h] = e.v; cap_w[h] = c.v; outside[h] = e.out ? 1 : 0
    }
    method = `chiller EER and output from ${pts.length} rated point${pts.length > 1 ? 's' : ''} by outdoor dry bulb (linear, held at the table's ends)`
    assumes.push('the condenser side is not modelled beyond the outdoor dry bulb')
    return { ok: true, curve: { id: g.id, kind: 'chiller', method, assumes, cop, cop_at: (h) => cop[h], cap_w, cap_const_w, outside, flow_c, source_c, min_modulation_ratio: pf.min_modulation_ratio, cd, cd_from: cdFrom, delivers_to: pf.delivers_to } }
  }

  // ── Heat pump ──────────────────────────────────────────────────────────────────────────────────────────────────
  const src = g.source
  if (src !== 'ambient_air' && src !== 'ambient_ground') bad(`system_groups[${gi}].source`, 'a heat pump curve needs the source ambient_air or ambient_ground')
  if (src === 'ambient_air' && pf.source_c != null) bad(`${p}.source_c`, 'an air source heat pump\'s source is the outdoor air; leave empty')
  if (src === 'ambient_ground' && pf.source_c == null) bad(`${p}.source_c`, 'required: the ground (brine) or water temperature reaching the heat pump, °C')
  if ((pf.points == null) === (pf.library == null)) bad(p, 'state either the rated points or a library curve, not both or neither')
  if (pf.flow_curve && !(pf.flow_curve.outdoor_lo_c < pf.flow_curve.outdoor_hi_c)) bad(`${p}.flow_curve`, 'the low outdoor point must be below the high one')
  if (pf.library != null) {
    const lib = RUHNAU_2019[pf.library]
    if (src != null && lib.source !== src) bad(`${p}.library`, `"${pf.library}" is a ${lib.name} curve; the system's source is ${src}`)
    if (pf.delivers_to !== 'water') bad(`${p}.delivers_to`, 'the library curves are for heat pumps heating water')
    if (g.capacity_kw == null) bad(`system_groups[${gi}].capacity_kw`, 'required: the library curve gives the COP only, so the heat pump\'s output (kW) is needed for its part load')
    else if (!(g.capacity_kw > 0)) bad(`system_groups[${gi}].capacity_kw`, 'must be above 0 (kW)')
  }
  let xs: number[] = [], ys: number[] = [], copG: number[][] = [], capG: number[][] = []
  if (pf.points != null) {
    if (g.capacity_kw != null) bad(`system_groups[${gi}].capacity_kw`, 'the heat pump\'s points state its output at each source and flow temperature; leave empty')
    const pts = pf.points
    pts.forEach((q, k) => {
      if (!(q.cop > 0)) bad(`${p}.points[${k}].cop`, 'must be above 0')
      if (!(q.capacity_kw > 0)) bad(`${p}.points[${k}].capacity_kw`, 'must be above 0 (kW)')
    })
    xs = uniqSorted(pts.map((q) => q.source_c)); ys = uniqSorted(pts.map((q) => q.flow_c))
    const seen = new Set<string>()
    for (const q of pts) { const k = `${q.source_c}|${q.flow_c}`; if (seen.has(k)) bad(`${p}.points`, `the point at source ${q.source_c} °C, flow ${q.flow_c} °C is given twice`); seen.add(k) }
    for (const x of xs) for (const y of ys) if (!seen.has(`${x}|${y}`)) bad(`${p}.points`, `a full grid is needed: no point at source ${x} °C, flow ${y} °C`)
    if (pf.delivers_to === 'air' && ys.length > 1) bad(`${p}.points`, 'an air-to-air heat pump states its points at one indoor rating temperature (flow_c)')
    if (!issues.length) {
      const by = (x: number, y: number) => pts.find((q) => q.source_c === x && q.flow_c === y)!
      copG = xs.map((x) => ys.map((y) => by(x, y).cop)); capG = xs.map((x) => ys.map((y) => by(x, y).capacity_kw * 1000))
    }
  }
  if (pf.delivers_to === 'water' && pf.flow_curve == null && g.design_flow_c == null) bad(`system_groups[${gi}].design_flow_c`, 'required: the flow temperature the heat pump heats the water to (or a weather compensation curve)')
  if (pf.delivers_to === 'air' && pf.flow_curve != null) bad(`${p}.flow_curve`, 'an air-to-air heat pump heats room air, not water; leave empty')
  if (issues.length) return { ok: false, issues }

  flow_c = new Float64Array(H)
  if (pf.points != null) cap_w = new Float64Array(H)
  else cap_const_w = g.capacity_kw! * 1000
  for (let h = 0; h < H; h++) {
    const te = hours.dry_bulb[h]
    const s = src === 'ambient_air' ? te : pf.source_c!
    const f = pf.delivers_to === 'air' ? ys[0] : pf.flow_curve ? compensatedFlow(pf.flow_curve, te) : g.design_flow_c!
    source_c[h] = s; flow_c[h] = f
    if (pf.points != null) {
      const c = bilinear(xs, ys, copG, s, f), q = bilinear(xs, ys, capG, s, f)
      cop[h] = c.v; cap_w![h] = q.v; outside[h] = c.out ? 1 : 0
    } else {
      const c = ruhnauCop(pf.library!, f, s)
      cop[h] = c.v; outside[h] = c.out ? 1 : 0
    }
  }
  const srcText = src === 'ambient_air' ? 'outdoor dry bulb' : `stated source ${pf.source_c} °C`
  const flowText = pf.delivers_to === 'air' ? `indoor ${ys[0]} °C as rated` : pf.flow_curve ? `weather-compensated flow ${pf.flow_curve.flow_at_lo_c} °C at ${pf.flow_curve.outdoor_lo_c} °C outdoors to ${pf.flow_curve.flow_at_hi_c} °C at ${pf.flow_curve.outdoor_hi_c} °C` : `flow ${g.design_flow_c} °C (design)`
  if (pf.points != null) {
    method = `heat pump COP and output from ${pf.points.length} rated points (manufacturer / BS EN 14511), bilinear in ${srcText} and ${flowText}, held at the table's edges`
    assumes.push('defrost: included in the rated points at A2 and below (BS EN 14511 integrated values); nothing added')
  } else {
    const lib = RUHNAU_2019[pf.library!]
    method = `generic ${lib.name} heat pump COP, Ruhnau et al. (2019) Sci Data 6:189 (COP = ${lib.a} ${lib.b < 0 ? '−' : '+'} ${Math.abs(lib.b)}·ΔT + ${lib.c}·ΔT², ΔT = flow − source ≥ ${RUHNAU_MIN_DT_K} K), ${srcText}, ${flowText}`
    assumes.push(`output held at the stated ${g.capacity_kw} kW: the library curve gives COP only`)
    assumes.push('the paper\'s 0.85 factor for losses measured in the field (Günther et al., Fraunhofer ISE) is not applied: only cycling (BS EN 14825 Cd) and pumps (Brief 114, if stated) are counted, so this seasonal COP can be above a real installation\'s or a stated SCOP; with the factor it would be 15 % lower')
    assumes.push('defrost: in the manufacturer data the curve is fitted to (BS EN 14511 integrated values); nothing added')
  }
  assumes.push('output read at the stated flow temperature; when the heat pump is short and its water falls (Brief 120 P2b), its COP is read at the lower flow, as EnergyPlus\'s EIR heat pump does (Engineering Reference eq 16.498)')
  const cop_at = (h: number, f: number) => (pf.points != null ? bilinear(xs, ys, copG, source_c[h], f).v : ruhnauCop(pf.library!, f, source_c[h]).v)
  return { ok: true, curve: { id: g.id, kind: 'heat_pump', method, assumes, cop, cop_at, cap_w, cap_const_w, outside, flow_c, source_c, min_modulation_ratio: pf.min_modulation_ratio, cd, cd_from: cdFrom, delivers_to: pf.delivers_to } }
}

/** The curve's output in hour h, W. */
export const curveCapW = (c: ResolvedCurve, h: number) => (c.cap_w ? c.cap_w[h] : c.cap_const_w!)

export interface CurveRun {
  /** Electricity each hour, W. */
  fuel_w: Float64Array
  /** The COP (EER) achieved each hour, part load included; NaN in an hour with no output. */
  cop_h: Float64Array
  /** Hours (in part) below the minimum modulation ratio, cycling. */
  hours_cycling: number
  /** Hours with output above the hour's capacity (only in a run without capacity limits): the full-output COP is used. */
  hours_above_capacity: number
}

/**
 * Electricity for the heat (cooling) `served_w` each hour, at the curve's COP and BS EN 14825 part load. `flow_h`: the
 * run's flow temperature each hour (a short heat pump feeding wet emitters); where it is below the curve's, the COP is
 * read there. Null: the curve's flow every hour.
 */
export function curveFuel(c: ResolvedCurve, served_w: ArrayLike<number>, flow_h: ArrayLike<number> | null = null): CurveRun {
  const H = served_w.length
  const fuel_w = new Float64Array(H), cop_h = new Float64Array(H).fill(NaN)
  let cyc = 0, above = 0
  for (let h = 0; h < H; h++) {
    const q = served_w[h]
    if (!(q > 0)) continue
    const cap = curveCapW(c, h)
    let plr = q / cap
    if (plr > 1 + 1e-9) { above++; plr = 1 }
    if (plr < c.min_modulation_ratio) cyc++
    const full = flow_h && c.flow_c && flow_h[h] < c.flow_c[h] - 1e-9 ? c.cop_at(h, flow_h[h]) : c.cop[h]
    const k = full * partLoadFactor(plr, c.min_modulation_ratio, c.cd, c.delivers_to)
    cop_h[h] = k
    fuel_w[h] = q / k
  }
  return { fuel_w, cop_h, hours_cycling: cyc, hours_above_capacity: above }
}
