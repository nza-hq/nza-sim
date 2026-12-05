/** Geometric window-frame shading (Dec 2026), against hand calculations. */
import { describe, expect, it } from 'vitest'
import { frameBeamFraction, frameDiffuseFactor } from '../shading'

const D = Math.PI / 180
const at = (altDeg: number) => [Math.sin(altDeg * D), Math.cos(altDeg * D)] as const

describe('window frame shading', () => {
  const fr = { depth_m: 0.8, window_width_m: 2, window_height_m: 1.8 }
  it('beam: sun square on at 60° altitude, only the overhang shades', () => {
    // 1 − 0.8·tan 60° / 1.8 = 1 − 1.38564 / 1.8 = 0.23020
    const [s, c] = at(60)
    expect(frameBeamFraction(fr, s, c, 0)).toBeCloseTo(0.2302, 4)
  })
  it('beam: sun 45° round and 30° up, fin and overhang together', () => {
    // fins: 1 − 0.8·tan 45° / 2 = 0.6; overhang: 1 − 0.8·tan 30° / (cos 45° · 1.8) = 0.63711; product 0.38227
    const [s, c] = at(30)
    expect(frameBeamFraction(fr, s, c, 45 * D)).toBeCloseTo(0.38227, 4)
    expect(frameBeamFraction(fr, s, c, -45 * D)).toBeCloseTo(0.38227, 4)
  })
  it('beam: sun behind the wall or below the horizon gives none', () => {
    const [s, c] = at(30)
    expect(frameBeamFraction(fr, s, c, 100 * D)).toBe(0)
    expect(frameBeamFraction(fr, 0, 1, 0)).toBe(0)
  })
  it('diffuse: no depth sees all its sky', () => {
    expect(frameDiffuseFactor({ ...fr, depth_m: 0 })).toBeCloseTo(1, 4)
  })
  it('diffuse: a very wide window is the 2D overhang view factor (crossed strings)', () => {
    // (√(P² + H²) − P) / H = (√(0.64 + 3.24) − 0.8) / 1.8 = 0.64987
    expect(frameDiffuseFactor({ depth_m: 0.8, window_width_m: 1e6, window_height_m: 1.8 })).toBeCloseTo(0.64987, 3)
  })
  it('diffuse: fins take more off a narrow window than a wide one', () => {
    const wide = frameDiffuseFactor({ depth_m: 0.8, window_width_m: 1e6, window_height_m: 1.8 })
    const f = frameDiffuseFactor(fr)
    expect(f).toBeLessThan(wide)
    expect(f).toBeGreaterThan(0.3)
  })
})
