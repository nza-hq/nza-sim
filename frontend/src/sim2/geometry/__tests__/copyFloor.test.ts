import { describe, expect, it } from 'vitest'
import { buildDocument } from '../toDocument'
import { allRooms, copyFloor, floorsOf, newPlan, onFloor, type Plan } from '../plan'

type XY = [number, number]
const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

/** One floor, 20 × 10 m, two rooms in two zones, a window on the south. */
function oneFloor(): Plan {
  return {
    ...newPlan(), building: { ...newPlan().building!, terrain: 'suburban' }, storey_height_m: 3,
    blocks: [rect(0, 0, 20, 10)],
    rooms: [{ id: 'r1', name: 'West', ring: rect(0, 0, 10, 10), zone: 'z1', space: 's1', systems: { heating: 'y1' } }, { id: 'r2', name: 'East', ring: rect(10, 0, 20, 10), zone: 'z2' }],
    zones: [{ id: 'z1', name: 'West', use: null, heating: null, cooling: null }, { id: 'z2', name: 'East', use: null, heating: null, cooling: null }],
    windows: [{ id: 'w1', wall: 0, t_m: 2, width_m: 2, height_m: 1.5, sill_m: 0.9, shading_m: 0 }],
    next: { room: 3, zone: 3, system: 1 },
  }
}

describe('copy floor up (3 Dec 2026, student tower)', () => {
  it('adds copies on top, each with new rooms, zones and windows, the rest as drawn', () => {
    const p = copyFloor(oneFloor(), 0, 3)
    const fs = floorsOf(p)
    expect(fs).toHaveLength(4)
    expect(fs.map((f) => f.name)).toEqual(['Ground floor', 'First floor', 'Second floor', 'Third floor'])
    expect(p.active_floor).toBe(3)
    const ids = allRooms(p).map((r) => r.id)
    expect(new Set(ids).size).toBe(8)
    expect(new Set(p.zones.map((z) => z.id)).size).toBe(8)
    expect(new Set(fs.flatMap((f) => f.windows.map((w) => w.id))).size).toBe(4)
    expect(p.zones.find((z) => z.id === fs[2]!.rooms[0]!.zone)!.name).toBe('West (Second floor)')
    // What was given to the room comes with it.
    expect(fs[3]!.rooms[0]!.space).toBe('s1')
    expect(fs[3]!.rooms[0]!.systems).toEqual({ heating: 'y1' })
    expect(fs[3]!.blocks).toEqual(fs[0]!.blocks)
    // The next numbers are past every id.
    expect(p.next.room).toBe(9)
    expect(p.next.zone).toBe(9)
  })

  it('a copied tower builds: every upper zone stands on the one below', () => {
    const p = onFloor(copyFloor(oneFloor(), 0, 2), 0)
    const b = buildDocument(p)
    expect(b.issues).toEqual([])
    const doc = b.doc as { zones: Array<{ id: string; floor: number }>; surfaces: Array<{ kind: string; zone_a: string; area_m2: number }> }
    expect(doc.zones.map((z) => z.floor)).toEqual([0, 0, 1, 1, 2, 2])
    expect(doc.surfaces.filter((s) => s.kind === 'ceiling').reduce((t, s) => t + s.area_m2, 0)).toBeCloseTo(400, 6)
  })

  it('copies the floor being asked for, even when the plan does not keep its next numbers', () => {
    const p = copyFloor({ ...oneFloor(), next: { room: 1, zone: 1, system: 1 } }, 0, 1)
    expect(new Set(allRooms(p).map((r) => r.id)).size).toBe(4)
    expect(new Set(p.zones.map((z) => z.id)).size).toBe(4)
  })
})

describe('building-wide notes on a stacked plan (3 Dec 2026, student tower)', () => {
  it('no "no space type states hot water" note when the bedrooms upstairs state it and the ground floor does not', async () => {
    const { buildTower } = await import('../../../../../scripts/example_student_tower_plan.mts')
    const b = buildDocument(buildTower({ upper: 1 }))
    expect(b.notes.filter((n) => n.includes('no space type states how much is used'))).toEqual([])
  })
})

describe('typed over the library (3 Dec 2026, student tower)', () => {
  it('a glazing type\'s typed g-value and an MVHR\'s typed recovery and fan power reach the model', async () => {
    const { buildTower } = await import('../../../../../scripts/example_student_tower_plan.mts')
    const p = buildTower({ upper: 1 })
    const gl = p.fabric_types.find((t) => t.element === 'glazing' && t.u === 1.2)!
    const typed = { ...p, fabric_types: p.fabric_types.map((t) => (t.id === gl.id ? { ...t, g: 0.28 } : t)), systems: p.systems.map((y) => (y.id === 'y3' ? { ...y, heat_recovery: 0.9, sfp: 0.7 } : y)) }
    const doc = buildDocument(typed).doc as any
    const glz = doc.surfaces.filter((s: any) => s.kind === 'glazing')
    expect(glz.length).toBeGreaterThan(0)
    expect(glz.every((s: any) => s.construction_ref.g_value_override === 0.28)).toBe(true)
    const mvhr = doc.zones.flatMap((z: any) => z.ventilation).filter((v: any) => v.kind === 'mvhr')
    expect(mvhr.length).toBeGreaterThan(0)
    expect(mvhr.every((v: any) => v.recovery_sensible_pct === 90 && v.sfp_w_per_l_s === 0.7)).toBe(true)
    // Not typed: the library's.
    const plain = buildDocument(p).doc as any
    expect(plain.surfaces.filter((s: any) => s.kind === 'glazing').every((s: any) => s.construction_ref.g_value_override === undefined)).toBe(true)
  })
})
