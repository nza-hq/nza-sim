/**
 * Brief 128 P4 (P02): demand by room. The run's per-zone results, handed back to the plan's rooms, with each room's
 * reference and linked record, and a CSV of the same rows.
 *
 * Joined on zone id: the document's zones are the plan's zones (`toDocument` writes `id: z.id`), and the run seam's
 * `Summary.zones[].id` is the document zone's id. One row per document zone, in the run's order, loft zones (no drawn
 * rooms) included; then any plan zone with rooms that the run has no entry for (its figures blank, never zero).
 *
 * Honest about zones (decision 4): a zone's figures are the zone's. Rooms sharing a zone are listed together on its
 * row, and nothing is split between them. Demand only (P02): the Summary holds heating and cooling demand per zone;
 * energy by fuel is per system, not per room, so no fuel, cost or carbon is on a row.
 *
 * No arithmetic on results except the floor-area sum (the rooms' rings) and kWh/m² (zone demand ÷ that area, one
 * decimal place). Every other figure is copied from the Summary exactly as it holds it. The Summary's per-zone series
 * and lists (monthly, balance by term, by surface, window solar) are not single figures and are not on a row; the
 * results panel and Explore show them.
 */
import { floorsOf, ringArea, type Plan, type PlanRoom } from '../geometry/plan'
import type { Summary } from './seam'

type SummaryZone = Summary['zones'][number]

export type RoomResultRow = {
  zone_id: string
  zone_name: string
  /** The floor the zone is on (the plan's floor name); null for a zone with no drawn rooms (a loft). */
  floor: string | null
  /** The zone's rooms, in plan order. The arrays line up: refs[i] and source_keys[i] are room_ids[i]'s ('' for none). */
  room_ids: string[]
  room_names: string[]
  refs: string[]
  source_keys: string[]
  rooms_in_zone: number
  /** Sum of the rooms' drawn areas, m²; null with no rooms. */
  floor_area_m2: number | null
  /** "N rooms share this zone; results are for the zone" (decision 4), or why a row has no rooms or no figures. */
  note: string | null
  /** False when the run's Summary has no entry for this zone: every figure below is then null. */
  in_results: boolean

  // As the Summary holds them for the zone (null: not held for this zone, or no entry).
  model_floor_m2: number | null
  heated: boolean | null
  cooled: boolean | null
  unconditioned: boolean | null
  heating_demand_kwh: number | null
  cooling_demand_kwh: number | null
  /** Zone demand ÷ floor_area_m2, one decimal place; null without both. */
  heating_demand_kwh_m2: number | null
  cooling_demand_kwh_m2: number | null
  /** Heated to hours (Summary `hours`; null when heated, or not, all year). */
  setpoint_c: number | null
  setback_c: number | null
  in_use_hours: number | null
  unmet_in_use_hours: number | null
  min_in_use_c: number | null
  morning_peak_w: number | null
  morning_peak_hour: number | null
  later_peak_w: number | null
  later_peak_hour: number | null
  emitters_limit_heating: boolean | null
  recovery_mornings: number | null
  recovery_median_h: number | null
  recovery_not_reached: number | null
  /** Hours in use below the heating setpoint (Summary `short.heating`), and the split by what held it there. */
  heating_unmet_hours: number | null
  heating_system_short_hours: number | null
  heating_both_short_hours: number | null
  heating_own_short_hours: number | null
  /** Hours in use above the cooling setpoint (Summary `short.cooling`), and the split. */
  cooling_unmet_hours: number | null
  cooling_system_short_hours: number | null
  cooling_both_short_hours: number | null
  cooling_own_short_hours: number | null
  /** Weather-driven air (Summary `air`; null under the fixed method). */
  air_leakage: 'weather' | 'q50_over_20' | null
  hours_windows_open: number | null
}

/** The figures part of a row: what the Summary holds for the zone, plus kWh/m². */
type Figures = Omit<RoomResultRow, 'zone_id' | 'zone_name' | 'floor' | 'room_ids' | 'room_names' | 'refs' | 'source_keys' | 'rooms_in_zone' | 'floor_area_m2' | 'note' | 'in_results'>

const blankFigures: Figures = {
  model_floor_m2: null, heated: null, cooled: null, unconditioned: null,
  heating_demand_kwh: null, cooling_demand_kwh: null, heating_demand_kwh_m2: null, cooling_demand_kwh_m2: null,
  setpoint_c: null, setback_c: null, in_use_hours: null, unmet_in_use_hours: null, min_in_use_c: null,
  morning_peak_w: null, morning_peak_hour: null, later_peak_w: null, later_peak_hour: null, emitters_limit_heating: null,
  recovery_mornings: null, recovery_median_h: null, recovery_not_reached: null,
  heating_unmet_hours: null, heating_system_short_hours: null, heating_both_short_hours: null, heating_own_short_hours: null,
  cooling_unmet_hours: null, cooling_system_short_hours: null, cooling_both_short_hours: null, cooling_own_short_hours: null,
  air_leakage: null, hours_windows_open: null,
}

const perM2 = (kwh: number | null, m2: number | null) => (kwh == null || m2 == null || !(m2 > 0) ? null : Math.round((kwh / m2) * 10) / 10)

function figures(z: SummaryZone, area: number | null): Figures {
  const h = z.hours, sh = z.short.heating, sc = z.short.cooling
  return {
    model_floor_m2: z.floor_m2, heated: z.heated, cooled: z.cooled, unconditioned: z.unconditioned,
    heating_demand_kwh: z.heating_kwh, cooling_demand_kwh: z.cooling_kwh,
    heating_demand_kwh_m2: perM2(z.heating_kwh, area), cooling_demand_kwh_m2: perM2(z.cooling_kwh, area),
    setpoint_c: h?.setpoint_c ?? null, setback_c: h?.setback_c ?? null, in_use_hours: h?.in_use_hours ?? null,
    unmet_in_use_hours: h?.unmet_in_use_hours ?? null, min_in_use_c: h?.min_in_use_c ?? null,
    morning_peak_w: h?.morning_peak?.w ?? null, morning_peak_hour: h?.morning_peak?.hour ?? null,
    later_peak_w: h?.later_peak?.w ?? null, later_peak_hour: h?.later_peak?.hour ?? null,
    emitters_limit_heating: h?.limited ?? null,
    recovery_mornings: h?.recovery?.mornings ?? null, recovery_median_h: h?.recovery?.median_h ?? null, recovery_not_reached: h?.recovery?.not_reached ?? null,
    heating_unmet_hours: sh?.unmet_hours ?? null, heating_system_short_hours: sh?.system_short_hours ?? null,
    heating_both_short_hours: sh?.both_short_hours ?? null, heating_own_short_hours: sh?.own_short_hours ?? null,
    cooling_unmet_hours: sc?.unmet_hours ?? null, cooling_system_short_hours: sc?.system_short_hours ?? null,
    cooling_both_short_hours: sc?.both_short_hours ?? null, cooling_own_short_hours: sc?.own_short_hours ?? null,
    air_leakage: z.air?.leakage ?? null, hours_windows_open: z.air?.hours_windows_open ?? null,
  }
}

/**
 * The zone's floor and its rooms there. A zone is on one floor: the first, ground up, that has one of its rooms; its
 * rooms on any other floor are left out of the model (`toDocument` buildStacked, which says so in a note), so they are
 * left out here too, and the area is the modelled rooms' only.
 */
function zoneRooms(plan: Plan): Map<string, { floor: string; rooms: PlanRoom[] }> {
  const out = new Map<string, { floor: string; rooms: PlanRoom[] }>()
  for (const f of floorsOf(plan)) {
    for (const r of f.rooms) {
      const at = out.get(r.zone)
      if (!at) out.set(r.zone, { floor: f.name, rooms: [r] })
      else if (at.floor === f.name) at.rooms.push(r)
    }
  }
  return out
}

export function byRoom(plan: Plan, summary: Pick<Summary, 'zones'> | null): RoomResultRow[] {
  const rooms = zoneRooms(plan)
  const row = (zone_id: string, name: string, z: SummaryZone | null): RoomResultRow => {
    const at = rooms.get(zone_id)
    const rs = at?.rooms ?? []
    const area = rs.length ? rs.reduce((t, r) => t + ringArea(r.ring), 0) : null
    const n = rs.length
    const note = !z ? 'Not in the run: no figures for this zone'
      : n === 0 ? 'No drawn rooms in this zone'
      : n > 1 ? `${n} rooms share this zone; results are for the zone`
      : null
    return {
      zone_id, zone_name: name, floor: at?.floor ?? null,
      room_ids: rs.map((r) => r.id), room_names: rs.map((r) => r.name), refs: rs.map((r) => r.ref ?? ''), source_keys: rs.map((r) => r.source_key ?? ''),
      rooms_in_zone: n, floor_area_m2: area, note, in_results: !!z,
      ...(z ? figures(z, area) : blankFigures),
    }
  }
  const out = (summary?.zones ?? []).map((z) => row(z.id, z.name, z))
  const seen = new Set(out.map((r) => r.zone_id))
  for (const z of plan.zones) if (!seen.has(z.id) && rooms.has(z.id)) out.push(row(z.id, z.name, null))
  return out
}

/** The CSV's columns, in order, with each header naming its unit. Demand, not energy (P02). */
export const CSV_COLUMNS: ReadonlyArray<{ key: keyof RoomResultRow; header: string }> = [
  { key: 'zone_id', header: 'Zone id' },
  { key: 'zone_name', header: 'Zone' },
  { key: 'floor', header: 'Floor' },
  { key: 'room_ids', header: 'Room ids' },
  { key: 'room_names', header: 'Rooms' },
  { key: 'refs', header: 'Reference' },
  { key: 'source_keys', header: 'Linked record' },
  { key: 'rooms_in_zone', header: 'Rooms in zone' },
  { key: 'floor_area_m2', header: 'Floor area of rooms (m²)' },
  { key: 'note', header: 'Note' },
  { key: 'in_results', header: 'In the run' },
  { key: 'model_floor_m2', header: 'Floor area in the model (m²)' },
  { key: 'heated', header: 'Heated' },
  { key: 'cooled', header: 'Cooled' },
  { key: 'unconditioned', header: 'Unconditioned (loft)' },
  { key: 'heating_demand_kwh', header: 'Heating demand (kWh)' },
  { key: 'cooling_demand_kwh', header: 'Cooling demand (kWh)' },
  { key: 'heating_demand_kwh_m2', header: 'Heating demand (kWh/m²)' },
  { key: 'cooling_demand_kwh_m2', header: 'Cooling demand (kWh/m²)' },
  { key: 'setpoint_c', header: 'Heating setpoint in hours (°C)' },
  { key: 'setback_c', header: 'Setback (°C)' },
  { key: 'in_use_hours', header: 'Hours in use (h)' },
  { key: 'unmet_in_use_hours', header: 'Hours in use below setpoint (h)' },
  { key: 'min_in_use_c', header: 'Lowest temperature in use (°C)' },
  { key: 'morning_peak_w', header: 'Morning peak heating (W)' },
  { key: 'morning_peak_hour', header: 'Morning peak hour (0-23)' },
  { key: 'later_peak_w', header: 'Later peak heating (W)' },
  { key: 'later_peak_hour', header: 'Later peak hour (0-23)' },
  { key: 'emitters_limit_heating', header: 'Emitters limit heating' },
  { key: 'recovery_mornings', header: 'Warm-up mornings' },
  { key: 'recovery_median_h', header: 'Warm-up median (h)' },
  { key: 'recovery_not_reached', header: 'Warm-up mornings not reaching setpoint' },
  { key: 'heating_unmet_hours', header: 'Heating unmet hours (h)' },
  { key: 'heating_system_short_hours', header: 'Heating unmet, system short (h)' },
  { key: 'heating_both_short_hours', header: 'Heating unmet, system and room units short (h)' },
  { key: 'heating_own_short_hours', header: 'Heating unmet, room units or warm-up (h)' },
  { key: 'cooling_unmet_hours', header: 'Cooling unmet hours (h)' },
  { key: 'cooling_system_short_hours', header: 'Cooling unmet, system short (h)' },
  { key: 'cooling_both_short_hours', header: 'Cooling unmet, system and room units short (h)' },
  { key: 'cooling_own_short_hours', header: 'Cooling unmet, room units or warm-up (h)' },
  { key: 'air_leakage', header: 'Air leakage method' },
  { key: 'hours_windows_open', header: 'Hours windows open (h)' },
]

/** One CSV field: quoted when it holds a comma, quote or line break; quotes doubled (RFC 4180). */
function field(v: unknown): string {
  const s = v == null ? '' : Array.isArray(v) ? v.join('; ') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * The rows as CSV text: a header row, then one line per row, CRLF line ends. Multi-room cells are joined by "; " in
 * room order (a room with no reference leaves its place empty). Starts with a byte-order mark so Excel reads it as
 * UTF-8 (accented names and references stay intact). Blank figures stay blank, never 0.
 */
export function toCsv(rows: readonly RoomResultRow[]): string {
  const lines = [CSV_COLUMNS.map((c) => field(c.header)).join(','), ...rows.map((r) => CSV_COLUMNS.map((c) => field(r[c.key])).join(','))]
  return `﻿${lines.join('\r\n')}\r\n`
}
