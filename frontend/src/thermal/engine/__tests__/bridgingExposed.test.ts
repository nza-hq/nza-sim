import { describe, expect, it } from 'vitest'
import { computeBridging, exposedOutline, ISO14683_DEFAULT_PSI as PSI } from '../bridging'

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

describe('exposedOutline (3 Dec 2026, office stress test): junctions only along outside walls', () => {
  it('a zone alone on its floor keeps its own polygon (one-zone and zone-per-storey documents unchanged)', () => {
    expect(exposedOutline([{ floor: 0, polygon: rect(0, 0, 10, 5) }, { floor: 1, polygon: rect(0, 0, 10, 5) }])).toEqual([null, null])
  })
  it('three rooms in a row: the middle room has only its two short outside walls and no outside corner', () => {
    const z = [{ floor: 0, polygon: rect(0, 0, 4, 6) }, { floor: 0, polygon: rect(4, 0, 8, 6) }, { floor: 0, polygon: rect(8, 0, 12, 6) }]
    const e = exposedOutline(z)
    expect(e[0]!.perimeter_m).toBeCloseTo(4 + 6 + 4, 9)
    expect(e[0]!.corners).toBe(2)
    expect(e[1]!.perimeter_m).toBeCloseTo(8, 9)
    expect(e[1]!.corners).toBe(0)
    // Together they have the building's outline: 2 × (12 + 6) and its four corners.
    expect(e.reduce((s, x) => s + x!.perimeter_m, 0)).toBeCloseTo(36, 9)
    expect(e.reduce((s, x) => s + x!.corners, 0)).toBe(4)
  })
  it('an inner corridor has no outside wall; a partly shared edge counts its outside part only', () => {
    const z = [{ floor: 0, polygon: rect(0, 0, 10, 4) }, { floor: 0, polygon: rect(0, 4, 10, 6) }, { floor: 0, polygon: rect(0, 6, 6, 10) }]
    const e = exposedOutline(z)
    expect(e[1]!.perimeter_m).toBeCloseTo(2 + 2 + 4, 9)  // its two ends, and the 4 m of its north side the top room does not cover
    expect(e[2]!.perimeter_m).toBeCloseTo(4 + 6 + 4, 9)
  })
  it('a loft (unconditioned) neither takes nor gives exposure', () => {
    const z = [{ floor: 1, polygon: rect(0, 0, 4, 6) }, { floor: 1, polygon: rect(4, 0, 8, 6), conditioning: 'unconditioned' }]
    expect(exposedOutline(z)).toEqual([null, null])
  })
  it('computeBridging uses the exposed perimeter and corners when given', () => {
    const args = { tb: { mode: 'iso14683_auto', multiplier: 1, alpha_pct: null }, polygon: rect(4, 0, 8, 6), storeys: 1, storey_height_m: 3, glazing_areas_m2: [], area_ua_w_per_k: 0 }
    const b = computeBridging({ ...args, zone_share: { has_roof: true, has_ground: true, shared_slabs: 0, window_perimeter_m: 0, exposed: { perimeter_m: 8, corners: 0 } } })
    expect(b.total_w_per_k).toBeCloseTo(8 * (PSI.wall_to_roof + PSI.wall_to_ground_floor), 9)
    const old = computeBridging({ ...args, zone_share: { has_roof: true, has_ground: true, shared_slabs: 0, window_perimeter_m: 0 } })
    expect(old.total_w_per_k).toBeCloseTo(20 * (PSI.wall_to_roof + PSI.wall_to_ground_floor) + 4 * 3 * PSI.external_corner, 9)
  })
})
