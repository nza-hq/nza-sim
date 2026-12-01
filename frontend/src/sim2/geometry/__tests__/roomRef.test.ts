/**
 * Brief 128 P2: a room's reference (`ref`) and linked-record key (`source_key`) on PlanRoom: kept through save and
 * load, kept through floor switching, never taken by a copy, flagged (not refused) when repeated, and never reaching
 * the model document.
 */
import { describe, expect, it } from 'vitest'
import { canonicalJSON } from '../../../thermal/schema/canonical'
import { duplicateAsks } from '../asks'
import { copyBlock } from '../outline'
import { allRooms, floorsOf, newPlan, onFloor, setRoomRef, upgradePlan, type Plan, type PlanRoom } from '../plan'
import { halveRoom } from '../rooms'
import { buildDocument } from '../toDocument'

type XY = [number, number]
const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

/** Ground 20 × 10 m (two rooms, two zones); first floor 12 × 10 m (one room). As floors.test.ts. */
function twoFloors(ids: Partial<Record<string, Pick<PlanRoom, 'ref' | 'source_key'>>> = {}): Plan {
  const room = (id: string, name: string, ring: XY[], zone: string): PlanRoom => ({ id, name, ring, zone, ...ids[id] })
  let p: Plan = { ...newPlan(), building: { ...newPlan().building!, terrain: 'suburban' }, storey_height_m: 3, zones: [1, 2, 3].map((n) => ({ id: `z${n}`, name: `Zone ${n}`, use: null, heating: null, cooling: null })) }
  p = { ...p, blocks: [rect(0, 0, 20, 10)], rooms: [room('r1', 'West', rect(0, 0, 10, 10), 'z1'), room('r2', 'East', rect(10, 0, 20, 10), 'z2')], next: { room: 4, zone: 4, system: 1 } }
  p = onFloor(p, 1)
  p = { ...p, blocks: [rect(4, 0, 16, 10)], rooms: [room('r3', 'Upstairs', rect(4, 0, 16, 10), 'z3')] }
  return upgradePlan(onFloor(p, 0))
}

/** The app's own save and load: ModelSave / saveModelVersion store canonicalJSON(JSON round trip); the editor's
 * loadPlan runs the stored JSON through upgradePlan. */
const save = (p: Plan) => canonicalJSON(JSON.parse(JSON.stringify(p)))
const load = (text: string) => upgradePlan(JSON.parse(text) as Plan)

const awkward = {
  r1: { ref: '12345-Z1-00-001', source_key: '6f1c2b0e-8d4a-4f7e-9c3b-2a5d7e9f1c04' },
  r2: { ref: 'Room "B", east wing' },
  r3: { ref: 'Salle d’été · 1er étage', source_key: 'passport/ULH/00-017' },
}

describe('Brief 128: reference and linked record on a room', () => {
  it('test 1: a plan with refs round-trips through save → load with both fields byte-identical', () => {
    const p = twoFloors(awkward)
    const text = save(p)
    const back = load(text)
    for (const r of allRooms(back)) {
      const want = awkward[r.id as keyof typeof awkward] as { ref?: string; source_key?: string }
      expect(r.ref).toBe(want.ref)
      expect(r.source_key).toBe(want.source_key)
      if (want.source_key === undefined) expect('source_key' in r).toBe(false)
    }
    // Saved again, byte for byte the same text: nothing is lost or reshaped on the way through.
    expect(save(back)).toBe(text)
  })

  it('test 2: a plan without them round-trips with no ref / source_key keys present', () => {
    const p = twoFloors()
    const text = save(p)
    expect(text).not.toContain('"ref":')
    expect(text).not.toContain('"source_key":')
    const back = load(text)
    for (const r of allRooms(back)) {
      expect('ref' in r).toBe(false)
      expect('source_key' in r).toBe(false)
    }
    expect(save(back)).toBe(text)
  })

  it('test 3: duplicating a room leaves the copy with neither field (the original keeps both)', () => {
    const p = twoFloors(awkward)
    const r = copyBlock(p, 0)
    if ('why' in r) throw new Error(r.why)
    const before = new Set(p.rooms.map((x) => x.id))
    const copies = r.plan.rooms.filter((x) => !before.has(x.id))
    expect(copies).toHaveLength(2)
    for (const c of copies) {
      expect('ref' in c).toBe(false)
      expect('source_key' in c).toBe(false)
    }
    expect(r.plan.rooms.find((x) => x.id === 'r1')).toMatchObject(awkward.r1)
    expect(r.plan.rooms.find((x) => x.id === 'r2')).toMatchObject(awkward.r2)
    // A new room made by halving is a new room too: the half that keeps the id keeps its reference, the other has none.
    const h = halveRoom(p, 'r1')
    if ('why' in h) throw new Error(h.why)
    const kept = h.plan.rooms.find((x) => x.id === 'r1')!
    const made = h.plan.rooms.find((x) => !before.has(x.id))!
    expect(kept).toMatchObject(awkward.r1)
    expect('ref' in made || 'source_key' in made).toBe(false)
  })

  it('test 4: the same ref on rooms on different floors raises exactly one ask naming both; different refs raise none', () => {
    const same = twoFloors({ r1: { ref: 'A' }, r3: { ref: 'A' } })
    const asks = duplicateAsks(same)
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({ field: 'ref', value: 'A' })
    expect(asks[0]!.rooms.map((r) => r.id).sort()).toEqual(['r1', 'r3'])
    expect(asks[0]!.text).toContain('West')
    expect(asks[0]!.text).toContain('Upstairs')
    // Seen the same from either floor being edited.
    expect(duplicateAsks(onFloor(same, 1))).toEqual(asks)

    expect(duplicateAsks(twoFloors({ r1: { ref: 'A' }, r3: { ref: 'B' } }))).toEqual([])
    // No reference at all raises nothing (normal).
    expect(duplicateAsks(twoFloors())).toEqual([])
    // A repeated linked record is its own ask.
    const keys = duplicateAsks(twoFloors({ r2: { source_key: 'k1' }, r3: { source_key: 'k1' } }))
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatchObject({ field: 'source_key', value: 'k1' })
  })

  it('test 5: " X " is stored as "X", and "" is stored as absent', () => {
    let p = setRoomRef(twoFloors(), 'r1', ' X ')
    expect(p.rooms.find((r) => r.id === 'r1')!.ref).toBe('X')
    p = setRoomRef(p, 'r1', '')
    expect('ref' in p.rooms.find((r) => r.id === 'r1')!).toBe(false)
    p = setRoomRef(p, 'r1', '   ')
    expect('ref' in p.rooms.find((r) => r.id === 'r1')!).toBe(false)
    // Other rooms, and the room's linked record, untouched.
    const q = setRoomRef(twoFloors(awkward), 'r1', '')
    expect(q.rooms.find((r) => r.id === 'r1')!.source_key).toBe(awkward.r1.source_key)
    expect(q.rooms.find((r) => r.id === 'r2')).toMatchObject(awkward.r2)
  })

  it('test 6: the model document is deep-equal with and without refs on every room', () => {
    const plain = buildDocument(twoFloors())
    const marked = buildDocument(twoFloors(awkward))
    expect(plain.ok).toBe(true)
    expect(marked).toEqual(plain)
    expect(JSON.stringify(marked.doc)).not.toContain('12345-Z1-00-001')
  })

  it('switching floors keeps both fields on every floor', () => {
    const p = twoFloors(awkward)
    for (const q of [onFloor(p, 1), onFloor(onFloor(p, 1), 0)]) {
      for (const f of floorsOf(q)) for (const r of f.rooms) expect(r).toMatchObject(awkward[r.id as keyof typeof awkward])
    }
  })
})
