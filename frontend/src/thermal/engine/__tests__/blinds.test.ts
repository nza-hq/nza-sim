/**
 * 3 Dec 2026: blinds people close (blinds.ts). The optics by hand, and the instant estimate's sun through a window
 * with a blind always closed against never closed.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { blindClosed, blindOptics, checkBlind, type Blind } from '../blinds'
import { parseEpw } from '../epw'
import { runMonthly } from '../monthly'
import { REFEREE_OPTIONS } from '../model'
import { airBoxDocument, AIR_SPEC } from './airBox'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const W = await parseEpw(new Uint8Array(fs.readFileSync(repo(AIR_SPEC.weather.file))))
const roller: Blind = { position: 'interior', solar_transmittance: 0.1, solar_reflectance: 0.5, closes_above_w_per_m2: 200 }

describe('blinds people close', () => {
  it('optics by hand: ρ·t / (1 − ρ·r) back out, ρ·a / (1 − ρ·r) into the glass', () => {
    const glass = { t_dif: 0.6, r_dif: 0.15, a_dif: 0.25 }
    const o = blindOptics(roller, glass)
    expect(o.out).toBeCloseTo((0.5 * 0.6) / (1 - 0.5 * 0.15), 12)
    expect(o.glass).toBeCloseTo((0.5 * 0.25) / (1 - 0.5 * 0.15), 12)
    expect(blindClosed(roller, 200)).toBe(false)
    expect(blindClosed(roller, 201)).toBe(true)
  })
  it('a blind\'s figures are checked', () => {
    expect(() => checkBlind({ ...roller, solar_reflectance: 1.2 }, 'b')).toThrow('0 to 1')
    expect(() => checkBlind({ ...roller, solar_transmittance: 0.6, solar_reflectance: 0.5 }, 'b')).toThrow('more than 1')
  })
  it('instant estimate: a blind always closed lets in (1 − out − glass) of the sun, never closed changes nothing', () => {
    const run = (blind: Blind | null) => {
      const { doc, lib } = airBoxDocument('R2_single')
      const d: any = structuredClone(doc)
      d.building.air = { method: 'today', exponent: null, single_sided_turbulence: null }
      d.controls = []
      for (const s of d.surfaces) { s.openings = []; if (s.kind === 'glazing') s.blind = blind }
      const z = runMonthly(d, W, lib, { solar: REFEREE_OPTIONS.solar, glazing_solar: 'optical', internal_gains: 'none' }).zones[0]!
      return { tr: z.breakdown.filter((l) => l.term === 'solar_transmitted').reduce((s, l) => s + l.kwh, 0), close: Math.abs(z.breakdown.reduce((s, l) => s + l.kwh, 0)) }
    }
    const none = run(null), never = run({ ...roller, closes_above_w_per_m2: 1e9 }), always = run({ ...roller, closes_above_w_per_m2: 0 })
    expect(never.tr).toBeCloseTo(none.tr, 9)
    expect(always.tr).toBeLessThan(none.tr * 0.8)
    expect(always.tr).toBeGreaterThan(none.tr * 0.5)
    expect(always.close).toBeLessThan(1e-6)
  })
})
