/**
 * Refusals from Briefs 130, 132, 135, 136, 137 and 138 in plain words: the thing by its name, the engine's reason, and
 * where in the editor it is typed (capabilityWords.ts, through the seam's explain).
 */
import { describe, expect, it } from 'vitest'
import { explain } from '../seam'

const doc: any = {
  zones: [{ id: 'z3', name: 'Classroom 1' }, { id: 'z10', name: 'Corridor' }],
  profiles: [{ id: 's1_lighting', label: 'School — Lighting (Classroom)' }],
  system_groups: [
    { id: 'heating_y3', label: 'VRF heating', service: 'heating', pipework: [] },
    { id: 'dhw_y7', label: 'Cylinder', service: 'dhw', pipework: [{ id: 'p1', label: 'Corridor flow and return' }] },
  ],
  interzone_air: [{ id: 'o1', label: 'Classroom 1 door', zone_a: 'z3', zone_b: 'z10' }],
  obstructions: { self_shading: false, blocks: [{ id: 'b1', label: 'Flats' }], trees: [] },
}

describe('capability refusals in plain words', () => {
  it('a curve point, a capacity beside points, a pipe run', () => {
    expect(explain('system_groups[0].performance.points[2].cop', 'must be above 0', doc).what).toBe('The performance curve of "VRF heating" (point 3, COP): must be above 0 (Systems, Heating, Performance curve).')
    expect(explain('system_groups[0].capacity_kw', "the heat pump's points state its output at each source and flow temperature; leave empty", doc).what).toMatch(/^"VRF heating": the heat pump's points .* leave empty \(Systems, Heating\)\.$/)
    expect(explain('system_groups[1].pipework[0].location.zone_id', 'zone "zx" does not exist', doc).what).toBe('Pipe run "Corridor flow and return" of "Cylinder" (where it loses its heat, room): zone "zx" does not exist (Systems, Hot water, Losses).')
  })
  it('moisture, daylight, openings, obstructions, and the fixed daylight cut', () => {
    expect(explain('zones[0].moisture.people_activity', "required: the people's latent heat, as latent_w_per_person on the occupancy profile or an activity here", doc).what).toMatch(/^Moisture in Classroom 1 \(people's activity\): needs the people's latent heat.*\(Spaces, its space type, Moisture\)\.$/)
    expect(explain('zones[0].daylight', "required: the room's windows and depth for daylight dimming", doc).what).toBe("Daylight in Classroom 1: needs the room's windows and depth for daylight dimming (Spaces, its space type, Daylight).")
    expect(explain('interzone_air[0].cd', 'required: the discharge coefficient (above 0, at most 1)', doc).what).toBe('The opening "Classroom 1 door" between Classroom 1 and Corridor (Cd): needs the discharge coefficient (above 0, at most 1) (Shape, Rooms, Openings between rooms).')
    expect(explain('obstructions.blocks[0].footprint', 'is not a ring', doc).what).toBe('"Flats" (footprint): is not a ring (Site, What shades the building).')
    expect(explain('profiles[0].daylight_factor', 'already cuts lighting by a fixed 0.6 between 09:00 and 17:00 for daylight; with daylight dimming on the lighting system, set it to 1', doc).what).toMatch(/\(Controls, its space type, Switching, Daylight factor\)\.$/)
  })
  it('other paths keep their usual wording', () => {
    expect(explain('zones[0].setpoints.heat_c', 'required', doc).what).not.toMatch(/Systems, Heating, Performance/)
  })
})
