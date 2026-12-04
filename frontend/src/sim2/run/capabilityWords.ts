/**
 * Refusals from the engines of Briefs 130, 132, 135, 136, 137 and 138, in plain words: what it is about (the system,
 * room or opening by its name), the engine's own reason, and where in the editor it is typed (capabilities.ts). Null:
 * not one of theirs, and the usual wording applies.
 */
import type { ModelDocument } from '../../thermal/schema/model'

const SERVICE: Record<string, string> = { heating: 'Heating', cooling: 'Cooling', dhw: 'Hot water', lighting: 'Lighting' }
const FIELD: Record<string, string> = {
  cop: 'COP', eer: 'EER', capacity_kw: 'output (kW)', source_c: 'source temperature', flow_c: 'flow temperature', outdoor_c: 'outdoor temperature',
  min_modulation_ratio: 'lowest steady output', cd: 'Cd', delivers_to: 'what it delivers to', flow_curve: 'weather compensation', library: 'library curve',
  location: 'where it loses its heat', zone_id: 'room', length: 'length', water_c: 'water temperature', loss: 'heat loss', schedule_ref: 'schedule', season_months: 'months',
  people_activity: "people's activity", sources: 'moisture sources', dehumidify: 'dehumidifying limit', humidify: 'humidifying limit', cooling_coil_supply_c: "coil's leaving air",
  capacitance_multiplier: 'moisture capacity multiplier', g_per_h: 'grams an hour',
  width_m: 'width', height_m: 'height', free_area_m2: 'free area', open_fraction: 'how far it is open', hours_ref: 'hours', transfer: 'air transfer', from_zone: 'room the air comes from',
  flow_ls: 'flow', balance: 'where the air goes back', zone_a: 'first room', zone_b: 'second room',
  footprint: 'footprint', top_m: 'height', bottom_m: 'bottom', transmittance_summer: 'summer transmittance', transmittance_winter: 'winter transmittance', summer_months: 'months in leaf',
  depth_m: 'depth', sill_m: 'sill', head_m: 'head', working_plane_m: 'working plane', window_surface_ids: 'windows', reference_points: 'control points',
  visible_transmittance: "glass's light transmittance", min_power_fraction: 'least power when dimmed', min_light_fraction: 'least light when dimmed', steps: 'steps',
}
/** The last named field of a path, with a list index said as a number ("point 3"). */
function fieldOf(rest: string): string {
  const parts = rest.split('.').filter(Boolean)
  const words = parts.map((p) => {
    const m = p.match(/^(\w+)\[(\d+)\]$/)
    if (m) return `${m[1] === 'points' ? 'point' : m[1] === 'pipework' ? 'run' : m[1] === 'sources' ? 'source' : m[1] === 'reference_points' ? 'control point' : m[1].replace(/_/g, ' ')} ${Number(m[2]) + 1}`
    return FIELD[p] ?? p.replace(/_/g, ' ')
  })
  return words.join(', ')
}
const say = (owner: string, rest: string, message: string, where: string) => {
  const f = fieldOf(rest)
  const msg = message.replace(/^required: /, 'needs ').replace(/^required$/, 'is needed')
  return `${owner}${f ? ` (${f})` : ''}: ${msg} (${where}).`
}

export function capabilityWords(path: string, message: string, doc: ModelDocument | null): string | null {
  const g = path.match(/^system_groups\[(\d+)\]\.?(performance|store_loss|pipework|daylight_control|occupancy_factor_fo|capacity_kw|source)(.*)$/)
  if (g) {
    const sg = doc?.system_groups[Number(g[1])]
    const name = `"${sg?.label || sg?.id || `system ${Number(g[1]) + 1}`}"`
    const svc = SERVICE[sg?.service ?? ''] ?? 'Systems'
    if (g[2] === 'performance') return say(`The performance curve of ${name}`, g[3], message, `Systems, ${svc}, Performance curve`)
    if ((g[2] === 'capacity_kw' || g[2] === 'source') && /curve|points/.test(message)) return say(name, '', message, `Systems, ${svc}`)
    if (g[2] === 'store_loss') return say(`The store of ${name}`, g[3], message, 'Systems, Hot water, Losses')
    if (g[2] === 'pipework') {
      const j = g[3].match(/^\[(\d+)\](.*)$/)
      const run = j ? sg?.pipework?.[Number(j[1])] : undefined
      return say(`Pipe run "${run?.label || run?.id || (j ? Number(j[1]) + 1 : '')}" of ${name}`, j ? j[2] : g[3], message, `Systems, ${svc}, Losses`)
    }
    if (g[2] === 'daylight_control' || g[2] === 'occupancy_factor_fo') return say(`The lighting ${name}`, g[2] === 'occupancy_factor_fo' ? 'occupancy sensing' : g[3], message, 'Systems, Lighting, Daylight dimming')
    return null
  }
  // Brief 137: a lighting profile's fixed daylight cut and dimming on its system would count daylight twice.
  const lp = path.match(/^profiles\[(\d+)\]\.daylight_factor$/)
  if (lp && /daylight dimming/.test(message)) {
    const pr = doc?.profiles[Number(lp[1])]
    return `The lighting "${pr?.label || pr?.id}" ${message} (Controls, its space type, Switching, Daylight factor).`
  }
  const z = path.match(/^zones\[(\d+)\]\.(moisture|daylight)(.*)$/)
  if (z) {
    const zone = doc?.zones[Number(z[1])]
    const zn = zone?.name || zone?.id || `zone ${Number(z[1]) + 1}`
    return z[2] === 'moisture'
      ? say(`Moisture in ${zn}`, z[3], message, /coil/.test(z[3]) ? 'Systems, Cooling, Moisture' : 'Spaces, its space type, Moisture')
      : say(`Daylight in ${zn}`, z[3], message, 'Spaces, its space type, Daylight')
  }
  const o = path.match(/^interzone_air\[(\d+)\](.*)$/)
  if (o) {
    const op = doc?.interzone_air?.[Number(o[1])]
    const zn = (id?: string) => doc?.zones.find((x) => x.id === id)?.name || id
    return say(`The opening "${op?.label || op?.id || Number(o[1]) + 1}"${op ? ` between ${zn(op.zone_a)} and ${zn(op.zone_b)}` : ''}`, o[2], message, 'Shape, Rooms, Openings between rooms')
  }
  const b = path.match(/^obstructions(?:\.(blocks|trees)\[(\d+)\])?(.*)$/)
  if (b) {
    const it = b[1] ? (doc?.obstructions?.[b[1] as 'blocks' | 'trees']?.[Number(b[2])]) : undefined
    return say(it ? `"${it.label || it.id}"` : 'What shades the building', b[3], message, 'Site, What shades the building')
  }
  return null
}
