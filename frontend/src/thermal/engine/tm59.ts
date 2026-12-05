/**
 * CIBSE TM59 (2017) overheating in homes (3 Dec 2026, student tower stress test; Linzie 3 Dec 22:15 "can we calculate
 * overheating"). Pure functions over a run's hourly results, on top of comfort.ts (TM52's adaptive maths, owned by the
 * school thread); nothing here changes a run.
 *
 *   Naturally ventilated homes (rooms that can open their windows):
 *   - Criterion A, every living room, kitchen and bedroom: hours with ΔT ≥ 1 K over TM52's category II maximum
 *     (θmax = 0.33·θrm + 18.8 + 3), May to September, no more than 3 % of the room's occupied hours. This is TM52's
 *     criterion 1 (assessAdaptive, method 'tm52', category II), read on its own: TM59 does not use TM52's 2 and 3.
 *   - Criterion B, bedrooms only: the operative temperature from 22:00 to 07:00 above 26 °C for no more than 1 % of
 *     the year's night hours (32 of 3,285: 33 or more fails).
 *   Homes mechanically ventilated with no opening windows (TM59 §3.2): the operative temperature above 26 °C for no more
 *   than 3 % of the occupied hours, all year.
 *   Communal corridors (TM59 §3.3): above 28 °C for no more than 3 % of the year's hours.
 *
 * Occupied hours are TM59's own (Table 2: bedrooms all day and night, living rooms and kitchens 09:00–22:00) unless
 * the caller gives others; they are not the model's occupancy profile, which TM59 replaces for the assessment.
 * Hours are from 1 January 00:00 (hour 0 is 00:00–01:00).
 */
import { assessAdaptive, ComfortError } from './comfort'

export type Tm59Room = 'bedroom' | 'living' | 'kitchen' | 'living_kitchen' | 'studio' | 'corridor'

/** TM59 Table 2's occupied hours, weight 1 or 0, for the weather year (8,760 or 8,784). */
export function tm59Occupied(kind: Tm59Room, hours = 8760): Float64Array {
  const out = new Float64Array(hours)
  for (let i = 0; i < hours; i++) {
    const h = i % 24
    out[i] = kind === 'bedroom' || kind === 'studio' || kind === 'corridor' ? 1 : h >= 9 && h < 22 ? 1 : 0
  }
  return out
}

/** The night hours of Criterion B, 22:00–07:00, every day of the year. */
export function tm59Night(hours = 8760): Float64Array {
  const out = new Float64Array(hours)
  for (let i = 0; i < hours; i++) { const h = i % 24; out[i] = h >= 22 || h < 7 ? 1 : 0 }
  return out
}

export interface Tm59Result {
  kind: Tm59Room
  ventilation: 'natural' | 'mechanical'
  /** Criterion A (natural) or the 26 °C / 3 % test (mechanical) or the corridor's 28 °C / 3 %. */
  a: { hours: number; limit_hours: number; occupied_hours: number; pass: boolean; basis: string }
  /** Criterion B (bedrooms and studios, natural only): night hours above 26 °C. Null where it does not apply. */
  b: { hours: number; limit_hours: number; pass: boolean } | null
  pass: boolean
  max_operative_c: number
}

/** One room's TM59 assessment from its hourly operative temperature and the outdoor dry bulb. */
export function assessTm59(inp: { operative_c: ArrayLike<number>; outdoor_c: ArrayLike<number>; kind: Tm59Room; ventilation: 'natural' | 'mechanical'; occupied?: ArrayLike<number> }): Tm59Result {
  const n = inp.operative_c.length
  if (n !== 8760 && n !== 8784) throw new ComfortError(`operative temperature must be 8,760 or 8,784 hourly values, found ${n}`)
  const occ = inp.occupied ?? tm59Occupied(inp.kind, n)
  let max = -Infinity
  for (let i = 0; i < n; i++) if (inp.operative_c[i] > max) max = inp.operative_c[i]
  const over = (limit: number, w: ArrayLike<number>) => { let s = 0; for (let i = 0; i < n; i++) if (w[i] > 0 && inp.operative_c[i] > limit) s += w[i]; return s }
  const sum = (w: ArrayLike<number>) => { let s = 0; for (let i = 0; i < n; i++) s += w[i]; return s }
  if (inp.kind === 'corridor') {
    const occH = sum(occ), hrs = over(28, occ)
    const a = { hours: hrs, limit_hours: 0.03 * occH, occupied_hours: occH, pass: hrs <= 0.03 * occH, basis: 'TM59 §3.3 corridors: above 28 °C for no more than 3 % of the hours' }
    return { kind: inp.kind, ventilation: inp.ventilation, a, b: null, pass: a.pass, max_operative_c: max }
  }
  if (inp.ventilation === 'mechanical') {
    const occH = sum(occ), hrs = over(26, occ)
    const a = { hours: hrs, limit_hours: 0.03 * occH, occupied_hours: occH, pass: hrs <= 0.03 * occH, basis: 'TM59 §3.2 mechanically ventilated: above 26 °C for no more than 3 % of occupied hours' }
    return { kind: inp.kind, ventilation: inp.ventilation, a, b: null, pass: a.pass, max_operative_c: max }
  }
  const ad = assessAdaptive({ operative_c: inp.operative_c, outdoor_c: inp.outdoor_c, occupied: occ, category: 'II', method: 'tm52' })
  const a = { hours: ad.criterion1.hours, limit_hours: ad.criterion1.limit_hours, occupied_hours: ad.occupied_hours, pass: ad.criterion1.pass, basis: 'TM59 Criterion A: ΔT ≥ 1 K over TM52 category II, May–September, no more than 3 % of occupied hours' }
  let b: Tm59Result['b'] = null
  if (inp.kind === 'bedroom' || inp.kind === 'studio') {
    const night = tm59Night(n)
    const nightH = sum(night), hrs = over(26, night)
    // 1 % of the year's night hours, as whole hours (32 of 3,285): 33 or more fails.
    const limit = Math.floor(0.01 * nightH)
    b = { hours: hrs, limit_hours: limit, pass: hrs <= limit }
  }
  return { kind: inp.kind, ventilation: inp.ventilation, a, b, pass: a.pass && (b ? b.pass : true), max_operative_c: max }
}
