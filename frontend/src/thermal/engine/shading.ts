/**
 * Overhang and fin shading factor per glazing surface (Brief 103 Part 4).
 *
 * Provenance: ported from frontend/src/utils/instantCalc.js computeShadingFactors (lines 284–332 at 63b7383), with
 * its constants WINDOW_HEIGHT_DEFAULT, ORIENT_OVERHANG_EFF and ORIENT_FIN_EFF. Diverged: takes one surface's
 * shading and facade label instead of the whole building. Physics unchanged (Rule 14: the same correlation).
 */
const WINDOW_HEIGHT_DEFAULT = 1.5
const ORIENT_OVERHANG_EFF = { north: 0.30, south: 0.85, east: 0.55, west: 0.55 } as const
const ORIENT_FIN_EFF = { north: 0.20, south: 0.30, east: 0.65, west: 0.65 } as const
const FIN_WIDTH = 6

export interface ShadingInput {
  overhang?: { depth_m: number; offset_m: number }
  fins?: { left_depth_m: number; right_depth_m: number }
  frame?: WindowFrame
}

/**
 * A frame round each window (Dec 2026, the plan's "shading round the window: frame of fins, overhang and sill"): an
 * overhang, two fins and a sill of one depth, flush with the window's edges, as a deep reveal.
 */
export interface WindowFrame { depth_m: number; window_width_m: number; window_height_m: number }

/** Fraction of incident solar that reaches the glazing, 0.15 to 1. */
export function shadingFactor(facade: 'north' | 'east' | 'south' | 'west', s: ShadingInput | undefined): number {
  // A frame takes today's mapping of the plan's shading depth (an overhang at the window head) in this correlation.
  const depth = Math.max(0, s?.overhang?.depth_m ?? s?.frame?.depth_m ?? 0)
  const offset = Math.max(0, s?.overhang?.offset_m ?? 0)
  const finL = Math.max(0, s?.fins?.left_depth_m ?? 0)
  const finR = Math.max(0, s?.fins?.right_depth_m ?? 0)
  const pfOverhang = depth / Math.max(WINDOW_HEIGHT_DEFAULT + offset, 0.1)
  const reductionOverhang = ORIENT_OVERHANG_EFF[facade] * Math.min(0.65, (pfOverhang * 0.5) / (1 + pfOverhang * 0.3))
  const pfFin = (finL + finR) / Math.max(FIN_WIDTH, 0.1)
  const reductionFin = ORIENT_FIN_EFF[facade] * Math.min(0.45, pfFin * 0.4)
  return Math.max(0.15, 1.0 - reductionOverhang - reductionFin)
}

/**
 * Geometric shading by a window frame (Dec 2026), by the sun's position each hour rather than one factor all year.
 *
 * For a direction at altitude β and horizontal angle φ from the window's outward normal, a ray from the window
 * reaches the frame's outer plane (depth d) shifted d·tan φ sideways and d·tan β / cos φ up, so the share of the
 * window from which it escapes the fins, overhang and sill is the product
 *     f(β, φ) = max(0, 1 − d·|tan φ| / W) · max(0, 1 − d·|tan β| / (cos φ · H))
 * (fins and overhang flush with the window's edges: the sunlit patch is the window shifted by the shadow; exact).
 *   - Beam: f at the sun's own β, φ, each hour.
 *   - Sky diffuse (isotropic): f averaged over the sky the window sees, weighted by cos θ dΩ, by midpoint rule:
 *         F_sky = (2/π) ∫₀^{π/2} ∫_{−π/2}^{π/2} cos²β · cos φ · f(β, φ) dφ dβ
 *   - Ground-reflected: not shaded. The sill and fins hide some ground, but the sill's own sunlit top reflects into the
 *     window much as the ground it hides; neither is counted, as EnergyPlus does without reflections (its FullExterior
 *     solar distribution, the referee). Shading the ground by the frame's view of it (the mirror of the sky's) took
 *     17 % more off the year's transmitted sun than EnergyPlus on the teaching block (0.8 m frames, Gatwick); unshaded
 *     it is 2 % under (61.0 against 62.3 MWh; the same block without frames 108.6 against 108.3). What is left is likely
 *     the circumsolar part of the Perez sky, which EnergyPlus shades as beam and this shades as sky.
 * The frame has no long-wave exchange of its own.
 */
export function frameBeamFraction(fr: WindowFrame, sinAlt: number, cosAlt: number, phi: number): number {
  const cp = Math.cos(phi)
  if (cp <= 0 || sinAlt <= 0) return 0
  const d = fr.depth_m
  const fx = 1 - (d * Math.abs(Math.tan(phi))) / fr.window_width_m
  const fz = 1 - (d * (sinAlt / Math.max(cosAlt, 1e-9))) / (cp * fr.window_height_m)
  return fx > 0 && fz > 0 ? fx * fz : 0
}

const diffuseCache = new Map<string, number>()
export function frameDiffuseFactor(fr: WindowFrame): number {
  const k = `${fr.depth_m}|${fr.window_width_m}|${fr.window_height_m}`
  const hit = diffuseCache.get(k)
  if (hit != null) return hit
  const N = 240
  const db = Math.PI / 2 / N, dp = Math.PI / N
  let s = 0
  for (let i = 0; i < N; i++) {
    const b = (i + 0.5) * db, sb = Math.sin(b), cb = Math.cos(b)
    for (let j = 0; j < N; j++) {
      const p = -Math.PI / 2 + (j + 0.5) * dp
      s += cb * cb * Math.cos(p) * frameBeamFraction(fr, sb, cb, p) * db * dp
    }
  }
  const v = (2 / Math.PI) * s
  diffuseCache.set(k, v)
  return v
}

export function checkFrame(fr: WindowFrame, path: string): void {
  if (!(fr.depth_m >= 0) || !(fr.window_width_m > 0) || !(fr.window_height_m > 0)) {
    throw new Error(`${path}: a window frame needs a depth of 0 or more and the window's width and height above 0`)
  }
}
