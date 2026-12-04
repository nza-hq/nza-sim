/**
 * Inputs for six engine capabilities that had document fields but no screen (4 Dec 2026, Linzie: "Spaces is demand,
 * Systems is energy", Profiles say when): what the editor holds while typing, and how it is written into the model
 * document. Placed as Linzie's rules put them:
 *
 *  Brief 130  a heat pump's or chiller's performance curve   Systems, the heating / cooling system (`performance`)
 *  Brief 132  a store's standing loss, pipework runs         Systems, the hot water / heating system (`store_loss`, `pipework`)
 *  Brief 135  moisture sources and humidity limits           Spaces, the space type (demand) → `zones[].moisture`
 *             the cooling coil's leaving air                 Systems, the cooling system → `zones[].moisture.cooling_coil_supply_c`
 *  Brief 136  neighbouring blocks and trees                  Site (`obstructions`)
 *  Brief 137  the room's daylight (reflectances, glass …)    Spaces, the space type + the drawing → `zones[].daylight`
 *             dimming to daylight, occupancy sensing         Systems, the lighting system (`daylight_control`, `occupancy_factor_fo`)
 *  Brief 138  doors, grilles, open links, transfers          Shape, Rooms ("Openings between rooms") → `interzone_air`
 *
 * Nothing is filled in. A box left empty stays empty: a field the schema lets be null goes to the document as null and
 * the run refuses it by path, in plain words (sim2/run/capabilityWords.ts); a field the schema needs (a zone, a length)
 * leaves that item out with a note naming what it needs. The only figures not typed are read from the drawing, and said
 * so: a room's window wall, its depth (floor area ÷ that wall's length) and its glass's sill and head.
 *
 * A plan with none of these fields writes exactly the document it wrote before (withCapabilities returns it untouched).
 */
import { ModelDocument, type HEAT_PUMP_LIBRARY } from '../../thermal/schema/model'
import { type Plan, type SpaceType, floorsOf, profileOf, ringArea, type XY } from './plan'

const r3 = (x: number) => Math.round(x * 1000) / 1000
const num = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)

// ─── Brief 130: performance curve (Systems, heating or cooling) ─────────────────────────────────────────────────
export type HpPoint = { source_c: number | null; flow_c: number | null; cop: number | null; capacity_kw: number | null }
export type ChPoint = { outdoor_c: number | null; eer: number | null; capacity_kw: number | null }
export type PlanCurve = {
  kind: 'heat_pump' | 'chiller'
  /** Heat pump: what it takes its heat from (the document group's source). */
  heat_source?: 'ambient_air' | 'ambient_ground' | null
  /** Heat pump: 'points' (rated points) or 'library' (a published curve). */
  by?: 'points' | 'library' | null
  library?: (typeof HEAT_PUMP_LIBRARY)[number] | null
  hp_points?: HpPoint[]
  ch_points?: ChPoint[]
  /** Weather compensation: flow temperature at two outdoor temperatures (null: the system's design flow). */
  flow_curve?: { outdoor_lo_c: number | null; flow_at_lo_c: number | null; outdoor_hi_c: number | null; flow_at_hi_c: number | null } | null
  /** Ground or water source: the brine / water temperature reaching it, °C. */
  source_c?: number | null
  delivers_to: 'water' | 'air' | null
  min_modulation_ratio: number | null
  /** Null: BS EN 14825's default for what it delivers to (labelled in the result). */
  cd: number | null
}
export const HP_LIBRARY_NAMES: Record<(typeof HEAT_PUMP_LIBRARY)[number], string> = {
  ruhnau2019_ashp: 'Air source (Ruhnau et al. 2019)',
  ruhnau2019_gshp: 'Ground source (Ruhnau et al. 2019)',
  ruhnau2019_wshp: 'Water source (Ruhnau et al. 2019)',
}
export const newCurve = (kind: PlanCurve['kind']): PlanCurve =>
  kind === 'chiller'
    ? { kind, ch_points: [], delivers_to: null, min_modulation_ratio: null, cd: null }
    : { kind, heat_source: null, by: null, library: null, hp_points: [], flow_curve: null, source_c: null, delivers_to: null, min_modulation_ratio: null, cd: null }

/** The document's `performance` (and a heat pump's source), or null with a note naming what is missing. */
export function curveToDocument(c: PlanCurve, name: string, notes: string[]): { performance: Record<string, unknown>; source?: string } | null {
  const miss: string[] = []
  if (c.delivers_to == null) miss.push('what it delivers to (water or room air)')
  if (!num(c.min_modulation_ratio)) miss.push('its lowest steady output (min modulation)')
  const partLoad = { delivers_to: c.delivers_to, min_modulation_ratio: c.min_modulation_ratio, cd: num(c.cd) ? c.cd : null }
  if (c.kind === 'chiller') {
    const pts = (c.ch_points ?? []).filter((p) => p.outdoor_c != null || p.eer != null || p.capacity_kw != null)
    if (!pts.length) miss.push('at least one rated point')
    if (pts.some((p) => !num(p.outdoor_c) || !num(p.eer) || !num(p.capacity_kw))) miss.push('every point\'s outdoor temperature, EER and output')
    if (miss.length) { notes.push(`${name}: its chiller curve needs ${miss.join(', ')} (Systems, Cooling, Performance curve); until then its fixed SEER is used`); return null }
    return { performance: { kind: 'chiller', points: pts.map((p) => ({ outdoor_c: p.outdoor_c, eer: p.eer, capacity_kw: p.capacity_kw })), ...partLoad } }
  }
  if (c.heat_source == null) miss.push('its heat source (outdoor air, or ground or water)')
  if (c.by == null) miss.push('rated points or a library curve')
  const pts = (c.hp_points ?? []).filter((p) => p.source_c != null || p.flow_c != null || p.cop != null || p.capacity_kw != null)
  if (c.by === 'library' && c.library == null) miss.push('which library curve')
  if (c.by === 'points' && !pts.length) miss.push('at least one rated point')
  if (c.by === 'points' && pts.some((p) => !num(p.source_c) || !num(p.flow_c) || !num(p.cop) || !num(p.capacity_kw))) miss.push('every point\'s source and flow temperature, COP and output')
  const fc = c.flow_curve
  if (fc && [fc.outdoor_lo_c, fc.flow_at_lo_c, fc.outdoor_hi_c, fc.flow_at_hi_c].some((v) => !num(v))) miss.push('both points of its weather compensation')
  if (miss.length) { notes.push(`${name}: its heat pump curve needs ${miss.join(', ')} (Systems, Heating, Performance curve); until then its fixed efficiency is used`); return null }
  return {
    source: c.heat_source!,
    performance: {
      kind: 'heat_pump',
      points: c.by === 'points' ? pts.map((p) => ({ source_c: p.source_c, flow_c: p.flow_c, cop: p.cop, capacity_kw: p.capacity_kw })) : null,
      library: c.by === 'library' ? c.library : null,
      flow_curve: fc ? { outdoor_lo_c: fc.outdoor_lo_c, flow_at_lo_c: fc.flow_at_lo_c, outdoor_hi_c: fc.outdoor_hi_c, flow_at_hi_c: fc.flow_at_hi_c } : null,
      source_c: num(c.source_c) ? c.source_c : null,
      ...partLoad,
    },
  }
}

// ─── Brief 132: store standing loss and pipework (Systems, hot water / heating) ─────────────────────────────────
export type PlanLossPlace = { kind: 'zone'; zone_id: string | null } | { kind: 'fixed'; ambient_c: number | null } | { kind: 'outdoor' }
export type PlanStoreLoss = {
  by: 'declared' | 'ua' | 'insulation'
  declared_kwh_per_24h?: number | null
  ua_w_per_k?: number | null
  area_m2?: number | null
  insulation_mm?: number | null
  conductivity_w_mk?: number | null
  location: PlanLossPlace | null
}
export type PlanPipe = {
  id: string
  label: string
  location: PlanLossPlace | null
  length_by: 'm' | 'm_per_m2'
  length: number | null
  water_c: number | null
  loss_by: 'w_per_m_k' | 'pipe'
  w_per_m_k?: number | null
  outside_diameter_mm?: number | null
  insulation_mm?: number | null
  conductivity_w_mk?: number | null
  emissivity?: number | null
  runs: 'continuous' | 'schedule' | null
  /** A schedule profile's key (with runs 'schedule'). */
  schedule?: string | null
  season_months?: number[] | null
}
export const newPipe = (id: string, n: number): PlanPipe => ({ id, label: `Pipe run ${n}`, location: null, length_by: 'm', length: null, water_c: null, loss_by: 'w_per_m_k', w_per_m_k: null, runs: null, schedule: null, season_months: null })

function placeOf(p: PlanLossPlace | null, miss: string[]): Record<string, unknown> | null {
  if (!p) { miss.push('where it loses its heat'); return null }
  if (p.kind === 'zone') { if (!p.zone_id) { miss.push('which room it is in'); return null } return { kind: 'zone', zone_id: p.zone_id } }
  if (p.kind === 'fixed') { if (!num(p.ambient_c)) { miss.push('the temperature of the space it is in'); return null } return { kind: 'fixed', ambient_c: p.ambient_c } }
  return { kind: 'outdoor' }
}
export function storeLossToDocument(s: PlanStoreLoss, name: string, notes: string[]): Record<string, unknown> | null {
  const miss: string[] = []
  const location = placeOf(s.location, miss)
  let loss: Record<string, number> | null = null
  if (s.by === 'declared') { if (num(s.declared_kwh_per_24h)) loss = { declared_kwh_per_24h: s.declared_kwh_per_24h }; else miss.push('its declared standing loss (kWh in 24 h)') }
  else if (s.by === 'ua') { if (num(s.ua_w_per_k)) loss = { ua_w_per_k: s.ua_w_per_k }; else miss.push('its heat loss coefficient (W/K)') }
  else if (num(s.area_m2) && num(s.insulation_mm) && num(s.conductivity_w_mk)) loss = { area_m2: s.area_m2, insulation_mm: s.insulation_mm, conductivity_w_mk: s.conductivity_w_mk }
  else miss.push('its surface area, insulation thickness and conductivity')
  if (miss.length || !loss || !location) { notes.push(`${name}: its store's standing loss needs ${miss.join(', ')} (Systems, Hot water, Losses); until then no store loss is counted`); return null }
  return { loss, location, default_from: null }
}
export function pipeToDocument(p: PlanPipe, name: string, notes: string[], sched: (key: string | null | undefined) => string | null): Record<string, unknown> | null {
  const miss: string[] = []
  const location = placeOf(p.location, miss)
  if (!num(p.length)) miss.push('its length')
  if (!num(p.water_c)) miss.push('its mean water temperature')
  let loss: Record<string, number> | null = null
  if (p.loss_by === 'w_per_m_k') { if (num(p.w_per_m_k)) loss = { w_per_m_k: p.w_per_m_k }; else miss.push('its heat loss per metre (W/m·K)') }
  else if ([p.outside_diameter_mm, p.insulation_mm, p.conductivity_w_mk, p.emissivity].every(num)) loss = { outside_diameter_mm: p.outside_diameter_mm!, insulation_mm: p.insulation_mm!, conductivity_w_mk: p.conductivity_w_mk!, emissivity: p.emissivity! }
  else miss.push('the pipe\'s outside diameter, insulation thickness, conductivity and surface emissivity')
  if (p.runs == null) miss.push('when it is hot')
  const schedule_ref = p.runs === 'schedule' ? sched(p.schedule) : null
  if (p.runs === 'schedule' && !schedule_ref) miss.push('its schedule')
  if (miss.length || !loss || !location) { notes.push(`${name}: pipe run "${p.label}" needs ${miss.join(', ')} (Systems, Losses); until then it is left out`); return null }
  return {
    id: p.id, label: p.label, location, length: p.length_by === 'm' ? { m: p.length } : { m_per_m2: p.length }, water_c: p.water_c, loss, runs: p.runs, schedule_ref,
    season_months: p.season_months?.length ? [...new Set(p.season_months)].sort((a, b) => a - b) : null, default_from: null,
  }
}

// ─── Brief 135: moisture (Spaces: sources and limits; Systems: the cooling coil) ───────────────────────────────
export type SpaceMoisture = {
  /** A row of the engine's ASHRAE table (moisture.ts PEOPLE_LATENT_ASHRAE); null: the occupancy profile states it. */
  people_activity: string | null
  sources: { id: string; label: string; g_per_h: number | null; schedule: string | null }[]
  dehumidify: { control: 'max_rh' | 'max_w' | 'shr' | 'adp'; value: number | null; bypass_factor?: number | null } | null
  humidify_min_rh: number | null
  capacitance_multiplier?: number | null
}
export const newMoisture = (): SpaceMoisture => ({ people_activity: null, sources: [], dehumidify: null, humidify_min_rh: null, capacitance_multiplier: null })

function moistureOf(m: SpaceMoisture, coil: number | null, spaceName: string, notes: string[], sched: (key: string | null | undefined) => string | null) {
  const sources = m.sources.flatMap((s) => {
    if (!num(s.g_per_h)) { notes.push(`${spaceName}: moisture source "${s.label}" needs its grams an hour (Spaces, Moisture); until then it is left out`); return [] }
    return [{ id: s.id, label: s.label, g_per_h: s.g_per_h, schedule_ref: s.schedule ? sched(s.schedule) : null }]
  })
  const d = m.dehumidify
  const v = d?.value ?? null
  const dehumidify = !d ? null
    : !num(v) || (d.control === 'adp' && !num(d.bypass_factor)) ? (notes.push(`${spaceName}: its dehumidifying limit needs its figure${d.control === 'adp' ? 's' : ''} (Spaces, Moisture); until then it is not dehumidified`), null)
      : d.control === 'max_rh' ? { control: 'max_rh', max_rh_pct: v }
        : d.control === 'max_w' ? { control: 'max_w', max_w_kg_per_kg: v }
          : d.control === 'shr' ? { control: 'shr', shr: v }
            : { control: 'adp', apparatus_dew_point_c: v, bypass_factor: d.bypass_factor }
  return {
    people_activity: m.people_activity, sources, capacitance_multiplier: num(m.capacitance_multiplier) ? m.capacitance_multiplier : null,
    dehumidify, humidify: num(m.humidify_min_rh) ? { min_rh_pct: m.humidify_min_rh } : null, cooling_coil_supply_c: coil,
  }
}

// ─── Brief 137: daylight (Spaces: the room; Systems: the dimming) ───────────────────────────────────────────────
export type SpaceDaylight = {
  working_plane_m: number | null
  floor_reflectance: number | null
  wall_reflectance: number | null
  ceiling_reflectance: number | null
  ground_reflectance: number | null
  /** The glass's visible transmittance: stated, or the glazing's g × a stated light-to-solar-gain ratio. */
  vt_by: 'stated' | 'ratio'
  vt: number | null
  maintenance_factor: number | null
  obstruction_deg: number | null
  /** Where the lighting is controlled from: one point at mid-depth, or two at a third and two thirds (half each). */
  points: 'one' | 'two' | null
}
export const newDaylight = (): SpaceDaylight => ({ working_plane_m: null, floor_reflectance: null, wall_reflectance: null, ceiling_reflectance: null, ground_reflectance: null, vt_by: 'stated', vt: null, maintenance_factor: null, obstruction_deg: null, points: null })
export type PlanDimming = {
  kind: 'on_off' | 'continuous' | 'continuous_off' | 'stepped'
  setpoint_by: 'lux' | 'space_lux'
  lux: number | null
  min_power_fraction: number | null
  min_light_fraction: number | null
  steps: number | null
}
export const DIMMING_KINDS: { key: PlanDimming['kind']; name: string }[] = [
  { key: 'continuous', name: 'Dims smoothly, stays on at its lowest' },
  { key: 'continuous_off', name: 'Dims smoothly, then switches off' },
  { key: 'stepped', name: 'Switches in steps' },
  { key: 'on_off', name: 'Switches off when daylight is enough' },
]

/** A zone's window wall from the drawing: its outside vertical glazing facing the way with the most glass. */
export function windowWall(doc: { surfaces: Array<Record<string, unknown>> }, zid: string, h: number) {
  const out = doc.surfaces.filter((s) => s.zone_a === zid && s.zone_b === 'outside' && Math.abs((s.tilt_deg as number) - 90) < 1e-6 && s.azimuth_deg != null)
  const glass = out.filter((s) => s.kind === 'glazing' && (s.area_m2 as number) > 0)
  if (!glass.length) return null
  const by = new Map<number, number>()
  for (const s of glass) by.set(s.azimuth_deg as number, (by.get(s.azimuth_deg as number) ?? 0) + (s.area_m2 as number))
  const az = [...by.entries()].sort((a, b) => b[1] - a[1])[0]![0]
  const length = out.filter((s) => s.azimuth_deg === az).reduce((t, s) => t + (s.area_m2 as number), 0) / h
  return { azimuth_deg: az, ids: glass.filter((s) => s.azimuth_deg === az).map((s) => s.id as string), length_m: length, faces: by.size }
}

// ─── Brief 138: openings between rooms (Shape, Rooms) ───────────────────────────────────────────────────────────
export type PlanInterzone = {
  id: string
  label: string
  kind: 'door' | 'grille' | 'open_link' | 'transfer'
  zone_a: string | null
  zone_b: string | null
  width_m?: number | null
  height_m?: number | null
  free_area_m2?: number | null
  cd?: number | null
  open_fraction?: number | null
  /** When it is open: a schedule profile's key, or 'always_on'. */
  hours?: string | null
  /** A stated flow one way: from zone_a ('a') or zone_b ('b'). */
  transfer?: { from: 'a' | 'b' | null; flow_ls: number | null; hours: string | null; balance: 'returns' | 'receiver_extract' | null } | null
}
export const INTERZONE_KINDS: { key: PlanInterzone['kind']; name: string }[] = [
  { key: 'door', name: 'Door' },
  { key: 'grille', name: 'Transfer grille' },
  { key: 'open_link', name: 'Open link (no door)' },
  { key: 'transfer', name: 'Stated air transfer' },
]
export function interzoneToDocument(o: PlanInterzone, notes: string[], sched: (key: string | null | undefined) => string | null): Record<string, unknown> | null {
  if (!o.zone_a || !o.zone_b) { notes.push(`"${o.label}": choose the two rooms it joins (Shape, Rooms, Openings between rooms); until then it is left out`); return null }
  const out: Record<string, unknown> = { id: o.id, label: o.label, kind: o.kind, zone_a: o.zone_a, zone_b: o.zone_b }
  if (o.kind !== 'transfer') {
    Object.assign(out, o.kind === 'grille' ? { free_area_m2: o.free_area_m2 ?? null } : { width_m: o.width_m ?? null }, { height_m: o.height_m ?? null, cd: o.cd ?? null, open_fraction: o.open_fraction ?? null, hours_ref: sched(o.hours) })
  }
  const t = o.transfer
  if (t) {
    const hours = sched(t.hours)
    const miss = [t.from == null ? 'which room the air comes from' : '', !num(t.flow_ls) ? 'its flow (l/s)' : '', !hours ? 'its hours' : ''].filter(Boolean)
    if (miss.length) { notes.push(`"${o.label}": its air transfer needs ${miss.join(', ')} (Shape, Rooms, Openings between rooms); until then the transfer is left out`); if (o.kind === 'transfer') return null }
    else out.transfer = { from_zone: t.from === 'a' ? o.zone_a : o.zone_b, flow_ls: t.flow_ls, hours_ref: hours, balance: t.balance }
  } else if (o.kind === 'transfer') { notes.push(`"${o.label}": state its air transfer (Shape, Rooms, Openings between rooms); until then it is left out`); return null }
  return out
}

// ─── Brief 136: what shades the building (Site) ─────────────────────────────────────────────────────────────────
/** An obstruction as typed: a rectangle `distance_m` from the building's centre on a compass `bearing_deg` (clockwise
 * from north), `width_m` across the line from the building and `depth_m` along it. `centre`: the building's centre it
 * was placed from (kept, so redrawing the building never moves a neighbour). */
export type ObstructionPlace = { distance_m: number | null; bearing_deg: number | null; width_m: number | null; depth_m: number | null; centre: [number, number] }
export type PlanObstruction = { id: string; label?: string; footprint: [number, number][]; bottom_m: number; top_m: number; place?: ObstructionPlace }
export type PlanTree = PlanObstruction & { transmittance_summer: number | null; transmittance_winter: number | null; summer_months: number[] }
export type PlanObstructions = { self_shading: boolean; blocks: PlanObstruction[]; trees: PlanTree[] }

/** The building's centre on plan: the area-weighted centroid of the ground floor's blocks. */
export function buildingCentre(plan: Plan): [number, number] {
  const bs = floorsOf(plan)[0]?.blocks ?? []
  let a = 0, cx = 0, cy = 0
  for (const b of bs) for (let i = 0; i < b.length; i++) {
    const [x0, y0] = b[i]!, [x1, y1] = b[(i + 1) % b.length]!
    const c = x0 * y1 - x1 * y0
    a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c
  }
  return Math.abs(a) < 1e-9 ? [0, 0] : [r3(cx / (3 * a)), r3(cy / (3 * a))]
}
/** The rectangle's corners (anticlockwise), or [] while a figure is missing. */
export function placedFootprint(p: ObstructionPlace): [number, number][] {
  if (![p.distance_m, p.bearing_deg, p.width_m, p.depth_m].every(num) || !(p.width_m! > 0) || !(p.depth_m! > 0)) return []
  const t = (p.bearing_deg! * Math.PI) / 180
  const u: XY = [Math.sin(t), Math.cos(t)], v: XY = [Math.cos(t), -Math.sin(t)]
  const c: XY = [p.centre[0] + p.distance_m! * u[0], p.centre[1] + p.distance_m! * u[1]]
  const d = p.depth_m! / 2, w = p.width_m! / 2
  const pt = (a: number, b: number): [number, number] => [r3(c[0] + a * d * u[0] + b * w * v[0]), r3(c[1] + a * d * u[1] + b * w * v[1])]
  const ring = [pt(-1, -1), pt(-1, 1), pt(1, 1), pt(1, -1)]
  return ringArea(ring) < 0 ? ring.reverse() : ring
}
export function obstructionsToDocument(o: PlanObstructions, notes: string[]) {
  const ok = <T extends PlanObstruction>(x: T) => {
    if (x.footprint.length >= 3 && x.top_m > x.bottom_m) return true
    notes.push(`${x.label || x.id}: needs its distance, bearing, width, depth and height (Site, What shades the building); until then it is left out`)
    return false
  }
  const leafy = (x: PlanTree) => {
    if (num(x.transmittance_summer) && num(x.transmittance_winter) && x.summer_months.length) return true
    notes.push(`${x.label || x.id}: needs the sun it lets through in leaf and bare, and its months in leaf (Site, What shades the building); until then it is left out`)
    return false
  }
  const strip = <T extends PlanObstruction>({ place: _p, ...x }: T) => x
  return { self_shading: o.self_shading, blocks: o.blocks.filter(ok).map(strip), trees: o.trees.filter((x) => ok(x) && leafy(x)).map(strip) }
}

// ─── The document ──────────────────────────────────────────────────────────────────────────────────────────────
type Doc = Record<string, unknown> & { zones: Array<Record<string, unknown>>; surfaces: Array<Record<string, unknown>>; system_groups: Array<Record<string, unknown>>; profiles: Array<Record<string, unknown>> }
export type Bands = Record<string, { sill_m: number; head_m: number }>

/** True when the plan states any of these inputs (the document is otherwise left exactly as it was built). */
export function statesCapabilities(plan: Plan): boolean {
  return plan.systems.some((s) => s.performance || s.store_loss || s.pipework?.length || s.coil_supply_c != null || s.dimming || s.occupancy_fo != null)
    || plan.spaces.some((s) => s.moisture || s.daylight) || !!plan.between_rooms?.length
}

/**
 * Adds what the plan states to the built document (in place, on a copy): system curves, losses and lighting controls on
 * their system groups, moisture and daylight on each zone from its space type (and its cooling system's coil), the
 * openings between rooms. `bands`: each glazing surface's lowest sill and highest head, from the drawing.
 */
export function addCapabilities(plan: Plan, doc0: Doc, bands: Bands, notes: string[]): Doc {
  const doc: Doc = { ...doc0, zones: doc0.zones.map((z) => ({ ...z })), system_groups: doc0.system_groups.map((g) => ({ ...g })), profiles: [...doc0.profiles] }
  const sched = (key: string | null | undefined): string | null => {
    if (!key) return null
    if (key === 'always_on') return 'always_on'
    const pr = profileOf(plan, key)
    if (!pr?.day_types) return null
    if (!doc.profiles.some((p) => p.id === key)) doc.profiles.push({ id: key, kind: 'schedule', label: pr.name, ...(pr.schedule_type === 'window_opening' ? { purpose: 'window_opening' } : {}), day_types: { weekday: pr.day_types.weekday, saturday: pr.day_types.saturday, sunday: pr.day_types.sunday } })
    return key
  }
  const sysOf = (gid: string) => {
    const g = doc.system_groups.find((x) => x.id === gid)
    return g ? plan.systems.find((s) => `${g.service}_${s.id}` === gid) : undefined
  }
  // Systems: curves, losses, lighting controls.
  for (const g of doc.system_groups) {
    const s = sysOf(g.id as string)
    if (!s) continue
    if (s.performance && (g.service === 'heating' || g.service === 'cooling')) {
      const c = curveToDocument(s.performance, s.name, notes)
      if (c) { g.performance = c.performance; if (c.source) g.source = c.source }
    }
    if (s.store_loss && g.service === 'dhw') { const x = storeLossToDocument(s.store_loss, s.name, notes); if (x) g.store_loss = x }
    if (s.pipework?.length && (g.service === 'heating' || g.service === 'dhw')) {
      const runs = s.pipework.map((p) => pipeToDocument(p, s.name, notes, sched)).filter((x): x is Record<string, unknown> => !!x)
      if (runs.length) g.pipework = runs
    }
    if (g.service === 'lighting') {
      const d = s.dimming
      if (d) g.daylight_control = {
        kind: d.kind, setpoint: d.setpoint_by === 'space_lux' ? 'space_lux' : num(d.lux) && d.lux > 0 ? { lux: d.lux } : (notes.push(`${s.name}: its dimming needs the light level it dims to (Systems, Lighting, Daylight dimming)`), 'space_lux'),
        ...(d.kind === 'continuous' || d.kind === 'continuous_off' ? { min_power_fraction: d.min_power_fraction, min_light_fraction: d.min_light_fraction } : {}),
        ...(d.kind === 'stepped' ? { steps: d.steps } : {}),
      }
      if (s.occupancy_fo != null) g.occupancy_factor_fo = s.occupancy_fo
    }
  }
  // Zones: moisture and daylight from the space type covering most of the zone.
  const rooms = floorsOf(plan).flatMap((f) => f.rooms)
  const spaceOf = (zid: string): SpaceType | undefined => {
    const by = new Map<string, number>()
    for (const r of rooms) if (r.zone === zid && r.space) by.set(r.space, (by.get(r.space) ?? 0) + ringArea(r.ring))
    const best = [...by.entries()].sort((a, b) => b[1] - a[1])[0]
    return best ? plan.spaces.find((x) => x.id === best[0]) : undefined
  }
  const coilNoted = new Set<string>()
  for (const z of doc.zones) {
    if (z.conditioning === 'unconditioned') continue
    const sp = spaceOf(z.id as string)
    const cool = doc.system_groups.find((g) => g.service === 'cooling' && (g.zones as string[]).includes(z.id as string))
    const coilSys = cool ? sysOf(cool.id as string) : undefined
    const coil = num(coilSys?.coil_supply_c) ? coilSys!.coil_supply_c! : null
    if (sp?.moisture) z.moisture = moistureOf(sp.moisture, coil, sp.name, notes, sched)
    else if (coil != null && coilSys && !coilNoted.has(coilSys.id)) { coilNoted.add(coilSys.id); notes.push(`${coilSys.name}: its coil's leaving air is stated, but ${z.name}'s space type states no moisture (Spaces, Moisture), so the coil does not dry its air`) }
    if (sp?.daylight) {
      const d = sp.daylight
      const h = plan.storey_height_m
      const ww = windowWall(doc, z.id as string, h)
      if (!ww) { notes.push(`${z.name}: its space type states daylight, but it has no outside windows (Spaces, Daylight)`); continue }
      const band = ww.ids.map((id) => bands[id]).filter(Boolean)
      if (!band.length) { notes.push(`${z.name}: its windows' sill and head could not be read from the drawing, so it has no daylight geometry`); continue }
      if (ww.faces > 1) notes.push(`${z.name}: windows face more than one way; its daylight comes from the wall with the most glass (one window wall per room is modelled)`)
      const miss = [d.working_plane_m, d.floor_reflectance, d.wall_reflectance, d.ceiling_reflectance, d.ground_reflectance, d.vt, d.maintenance_factor, d.obstruction_deg].some((v) => !num(v)) || d.points == null
      if (miss) { notes.push(`${sp.name}: its daylight needs every figure and where the lighting is controlled from (Spaces, Daylight); until then its rooms have no daylight geometry`); continue }
      const depth = r3((z.area_m2 as number) / (z.storeys as number) / ww.length_m)
      z.daylight = {
        window_surface_ids: ww.ids, depth_m: depth,
        sill_m: r3(Math.min(...band.map((b) => b!.sill_m))), head_m: r3(Math.max(...band.map((b) => b!.head_m))),
        working_plane_m: d.working_plane_m, obstruction_deg: d.obstruction_deg,
        reflectance: { floor: d.floor_reflectance, walls: d.wall_reflectance, ceiling: d.ceiling_reflectance }, ground_reflectance: d.ground_reflectance,
        visible_transmittance: d.vt_by === 'stated' ? { stated: d.vt } : { light_to_solar_gain: d.vt }, maintenance_factor: d.maintenance_factor,
        reference_points: d.points === 'one' ? [{ depth_m: r3(depth / 2), fraction: 1 }] : [{ depth_m: r3(depth / 3), fraction: 0.5 }, { depth_m: r3((2 * depth) / 3), fraction: 0.5 }],
      }
    }
  }
  // Openings between rooms.
  if (plan.between_rooms?.length) {
    const list = plan.between_rooms.map((o) => interzoneToDocument(o, notes, sched)).filter((x): x is Record<string, unknown> => !!x)
    if (list.length) doc.interzone_air = list
  }
  return doc
}

/** The built document with the capabilities added, checked again by the schema. */
export function withCapabilities<B extends { doc: unknown; ok: boolean; issues: { path: string; message: string }[]; notes: string[]; bands?: Bands }>(plan: Plan, b: B): B {
  if (!statesCapabilities(plan)) return b
  const notes = [...b.notes]
  const doc = addCapabilities(plan, b.doc as Doc, b.bands ?? {}, notes)
  const res = ModelDocument.safeParse(doc)
  return { ...b, doc, ok: res.success, issues: res.success ? [] : res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), notes: [...new Set(notes)] }
}
