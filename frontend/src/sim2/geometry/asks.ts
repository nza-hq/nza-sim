/**
 * 19 Nov 2026 (Linzie: "how we input information before we run the model"): what one room asks for, from what its space
 * type states: its people at full occupancy, its fresh air and its lighting power. Shown on the room cards and beside the
 * inputs, so a stated rate can be checked against the room it lands in before the run.
 *
 * Each figure is worked out by the engine's own helper (`flowLs` for air, `lightingWm2` for lux), at the room's own floor
 * and people; the run works out the same for each zone. Nothing here is stored.
 */
import { flowLs } from '../../thermal/engine/ventilation'
import { lightingWm2 } from '../../thermal/engine/lighting'
import { freshAirOf } from './toDocument'
import { system } from '../library/library'
import { type Plan, type PlanRoom, type SpaceType, floorsOf, lightingBy, ringArea, roomLuminaires } from './plan'

export type RoomAsks = {
  area_m2: number
  /** People at full occupancy × occupancy rate (the run's design people); null when the space type counts none. */
  people: number | null
  /** Fresh air, l/s; null when not stated (`fresh_why` says why). */
  fresh_l_s: number | null
  fresh_why: string | null
  /** From the space type (true) or the ventilation system's own flow (plans before 19 Nov). */
  fresh_from_space: boolean
  /** Lighting while fully lit, W and W/m²; null when not stated (`light_why` says why). */
  light_w: number | null
  light_wm2: number | null
  light_how: string | null
}

export function roomPeople(sp: SpaceType | undefined, area_m2: number): number | null {
  if (!sp) return null
  const dens = sp.people_basis === 'per_room' ? sp.people_per_room : sp.people_per_m2
  if (dens == null || dens <= 0 || sp.occupancy_rate == null) return null
  return (sp.people_basis === 'per_room' ? dens : dens * area_m2) * sp.occupancy_rate
}

export function roomAsks(plan: Plan, room: PlanRoom): RoomAsks {
  const sp = plan.spaces.find((x) => x.id === room.space)
  const area_m2 = ringArea(room.ring)
  const people = roomPeople(sp, area_m2)
  const at = { area_m2, height_m: plan.storey_height_m, people: () => people ?? NaN }
  // Fresh air: the space type's, else the ventilation system's own flow (as the document writes it).
  let fresh_l_s: number | null = null, fresh_why: string | null = null, fresh_from_space = false
  const vent = plan.systems.find((y) => y.id === room.systems?.ventilation)
  const fa = freshAirOf(sp)
  if (fa) {
    fresh_from_space = true
    if (!fa.length) fresh_why = 'figure not typed'
    else if (fa.some((f) => f.basis === 'per_person') && people == null) fresh_why = 'needs people and the occupancy rate'
    else fresh_l_s = fa.reduce((t, f) => t + flowLs(f.rate, f.basis === 'per_room' ? 'constant' : f.basis, at), 0)
  } else if (vent?.flow != null) {
    const ty = system(vent.template)?.type
    fresh_l_s = flowLs(vent.flow, ty === 'mvhr' || ty === 'mev' ? 'per_m2' : 'ach', at)
  } else fresh_why = 'not stated'
  // Lighting: lux × the luminaires' efficacy, a W/m² stated directly, or the luminaires counted in the room.
  let light_w: number | null = null, light_how: string | null = null
  const by = sp ? lightingBy(sp) : null
  const lum = plan.systems.find((y) => y.id === room.systems?.lighting)
  if (sp && by === 'lux') {
    if (sp.lux == null) light_how = 'lux not typed'
    else if (lum?.efficacy != null) { light_w = lightingWm2(sp.lux, lum.efficacy) * area_m2; light_how = `${sp.lux} lux × ${lum.efficacy}` }
    else light_how = 'needs its luminaires\' efficacy'
  } else if (sp && by === 'w_per_m2') {
    if (sp.lighting_w_per_m2 != null) { light_w = sp.lighting_w_per_m2 * area_m2; light_how = 'W/m² stated' } else light_how = 'W/m² not typed'
  } else if (sp && by === 'luminaires') {
    const l = roomLuminaires(plan, room)
    if (!l.items.length) light_how = 'no luminaires given'
    else if (l.watts == null) light_how = 'a luminaire has no watts'
    else { light_w = l.watts; light_how = l.items.map((i) => `${i.count} × ${i.type.watts} W`).join(' + ') }
  }
  return { area_m2, people, fresh_l_s, fresh_why, fresh_from_space, light_w, light_wm2: light_w != null ? light_w / area_m2 : null, light_how }
}

/**
 * Brief 128 (decision 5): one reference, or one linked record, on more than one room. Flagged, never blocking: the run
 * still goes ahead, and a room with no reference raises nothing. Every floor is checked. One ask per repeated value,
 * naming every room that has it. Values are compared exactly as stored (no format rule, decision 6).
 */
export type DuplicateAsk = {
  field: 'ref' | 'source_key'
  value: string
  rooms: { id: string; name: string; floor: string }[]
  text: string
}

export function duplicateAsks(plan: Plan): DuplicateAsk[] {
  const floors = floorsOf(plan)
  const many = floors.length > 1
  const out: DuplicateAsk[] = []
  for (const field of ['ref', 'source_key'] as const) {
    const by = new Map<string, DuplicateAsk['rooms']>()
    for (const f of floors) {
      for (const r of f.rooms) {
        const v = r[field]
        if (typeof v !== 'string' || v === '') continue
        const list = by.get(v) ?? []
        list.push({ id: r.id, name: r.name, floor: f.name })
        by.set(v, list)
      }
    }
    for (const [value, rooms] of by) {
      if (rooms.length < 2) continue
      const named = rooms.map((r) => (many ? `${r.name} (${r.floor.toLowerCase()})` : r.name))
      const list = named.length === 2 ? named.join(' and ') : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`
      const what = field === 'ref' ? 'Reference' : 'Linked record'
      out.push({ field, value, rooms, text: `${what} ${value} is on ${rooms.length} rooms: ${list}.` })
    }
  }
  return out
}
