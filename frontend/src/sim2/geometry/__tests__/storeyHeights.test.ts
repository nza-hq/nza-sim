import { describe, expect, it } from 'vitest'
import { buildDocument } from '../toDocument'
import { floorHeights, floorsOf, newPlan, onFloor, roomHeight, type Plan } from '../plan'

type XY = [number, number]
const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

/** Ground 20 × 10 m: a 1960s room (the plan's 3 m) beside a 1990s wing room at 3.6 m; one 3 m room upstairs. */
function mixed(): Plan {
  let p: Plan = { ...newPlan(), building: { ...newPlan().building!, terrain: 'suburban' }, storey_height_m: 3, zones: [1, 2, 3].map((n) => ({ id: `z${n}`, name: `Zone ${n}`, use: null, heating: null, cooling: null })) }
  p = { ...p, blocks: [rect(0, 0, 20, 10)], rooms: [{ id: 'r1', name: 'Core', ring: rect(0, 0, 10, 10), zone: 'z1' }, { id: 'r2', name: 'Wing', ring: rect(10, 0, 20, 10), zone: 'z2', height_m: 3.6 }] }
  p = onFloor(p, 1)
  p = { ...p, blocks: [rect(0, 0, 10, 10)], rooms: [{ id: 'r3', name: 'Upstairs', ring: rect(0, 0, 10, 10), zone: 'z3' }] }
  return onFloor(p, 0)
}

describe('storey heights by room and by floor (3 Dec 2026, extended office)', () => {
  it('a room states its own floor-to-floor height; others take the floor\'s, then the plan\'s', () => {
    const p = mixed()
    expect(roomHeight(p, p.rooms[0]!)).toBe(3)
    expect(roomHeight(p, p.rooms[1]!)).toBe(3.6)
    // Floors stack at the floor's own height (the plan's here); a taller room does not lift the floor above.
    expect(floorHeights(p)).toEqual([3, 3])
  })

  it('each zone\'s walls and volume take its own height; the shared wall is the lower room\'s, with a note', () => {
    const b = buildDocument(mixed())
    expect(b.issues).toEqual([])
    const doc = b.doc as any
    const z = (id: string) => doc.zones.find((x: any) => x.id === id)
    expect(z('z1').height_m).toBeCloseTo(3, 9)
    expect(z('z2').height_m).toBeCloseTo(3.6, 9)
    const out = (zone: string) => doc.surfaces.filter((x: any) => x.zone_a === zone && x.kind === 'wall' && x.zone_b === 'outside').reduce((t: number, x: any) => t + x.area_m2 + (x.openings ?? []).reduce((u: number, o: any) => u + o.area_m2, 0), 0)
    // Outside walls: 30 m of run each (three sides of a 10 × 10 room).
    expect(out('z1')).toBeCloseTo(30 * 3, 6)
    expect(out('z2')).toBeCloseTo(30 * 3.6, 6)
    const part = doc.surfaces.filter((x: any) => x.kind === 'partition' && ((x.zone_a === 'z1' && x.zone_b === 'z2') || (x.zone_a === 'z2' && x.zone_b === 'z1')))
    expect(part.reduce((t: number, x: any) => t + x.area_m2, 0)).toBeCloseTo(10 * 3, 6)
    expect(b.notes.some((n: string) => /heights differ by 0\.6 m/.test(n))).toBe(true)
  })

  it('a floor states its height for every room on it that does not state its own', () => {
    let p = mixed()
    const fs = floorsOf(p)
    p = { ...p, floors: fs.map((f, i) => (i === 1 ? { ...f, height_m: 4 } : f)) }
    const b = buildDocument(p)
    expect(b.issues).toEqual([])
    expect((b.doc as any).zones.find((x: any) => x.id === 'z3').height_m).toBeCloseTo(4, 9)
  })
})
