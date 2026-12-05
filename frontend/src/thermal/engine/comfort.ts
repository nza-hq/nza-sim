/**
 * Overheating assessment by adaptive comfort (Dec 2026, Linzie 3 Dec 22:15: "can we calculate overheating … go with
 * BB101 criteria for a classroom"). Pure functions over hourly results; nothing here changes a run.
 *
 * Method: CIBSE TM52 (2013), which BB101 (2018) adopts for naturally ventilated (free-running) teaching spaces.
 *   - Daily mean outdoor dry bulb θod, and the exponentially weighted running mean θrm (BS EN 15251 / BS EN 16798-1):
 *       θrm(d) = (1 − α)·θod(d − 1) + α·θrm(d − 1), α = 0.8
 *     seeded by running the recursion round the weather year twice (a year of α = 0.8 leaves no trace of the seed).
 *   - Comfort temperature θcomf = 0.33·θrm + 18.8. Maximum acceptable θmax = θcomf + 2 / 3 / 4 K for category I / II / III.
 *   - ΔT = θop − θmax, rounded to the nearest whole degree (TM52 §6.1.2).
 *   - Criterion 1, hours of exceedance He: occupied hours in the period with ΔT ≥ 1 K.
 *       TM52: He ≤ 3 % of the occupied hours in the period.   BB101 (2018): He ≤ 40 hours.
 *   - Criterion 2, daily weighted exceedance We = Σ ΔT over the day's occupied hours with ΔT > 0 (hours × weighting
 *     factor ΔT). We ≤ 6 on every day.
 *   - Criterion 3, upper limit: ΔT shall not exceed 4 K in any occupied hour (TM52 text, "shall not exceed": a rounded
 *     ΔT of 4 passes, 5 fails; some tools fail at 4, labelled in the result).
 *   - Pass rule. TM52: a room fails if it fails any two of the three. BB101 (2018): criterion 1 must be met; criteria 2
 *     and 3 are reported (CIBSE Journal CPD 138, Dec 2018). Both verdicts are returned; `method` picks the headline.
 *
 * Occupancy is an hourly weight 0..1 (a half-occupied hour counts half an hour), so a 09:00–15:30 day is expressible.
 * Period defaults to 1 May to 30 September inclusive (TM52 and BB101), counted on the weather year's own calendar.
 * TM52 and EN 16798-1 state the adaptive limits for 10 ≤ θrm ≤ 30 °C; occupied hours outside that are counted and
 * reported, and assessed with the same equation (as TM52 tools do), never silently dropped.
 */

export type ComfortCategory = 'I' | 'II' | 'III'
export type OverheatingMethod = 'tm52' | 'bb101'

export class ComfortError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ComfortError'
  }
}

const ALPHA = 0.8
const CATEGORY_K: Record<ComfortCategory, number> = { I: 2, II: 3, III: 4 }

const checkHourly = (a: ArrayLike<number>, what: string): number => {
  const n = a.length
  if (n !== 8760 && n !== 8784) throw new ComfortError(`${what} must be 8,760 or 8,784 hourly values, found ${n}`)
  for (let i = 0; i < n; i++) if (!Number.isFinite(a[i])) throw new ComfortError(`${what} hour ${i} is not a number`)
  return n
}

/** Daily mean outdoor dry bulb, one per day of the weather year (365 or 366). */
export function dailyMeanOutdoor(outdoor_c: ArrayLike<number>): Float64Array {
  const n = checkHourly(outdoor_c, 'outdoor temperature')
  const days = n / 24
  const out = new Float64Array(days)
  for (let d = 0; d < days; d++) {
    let s = 0
    for (let h = 0; h < 24; h++) s += outdoor_c[d * 24 + h]
    out[d] = s / 24
  }
  return out
}

/** Running mean outdoor temperature θrm for each day (uses the days before it, never the day itself). */
export function runningMeanOutdoor(daily: ArrayLike<number>, alpha = ALPHA): Float64Array {
  const D = daily.length
  if (D < 7) throw new ComfortError('the running mean needs at least a week of daily means')
  if (!(alpha > 0 && alpha < 1)) throw new ComfortError('alpha must be between 0 and 1')
  // Seed: the mean of the last week of the year (the days before 1 January, wrapping the weather year).
  let trm = 0
  for (let k = 1; k <= 7; k++) trm += daily[D - k]
  trm /= 7
  const out = new Float64Array(D)
  for (let pass = 0; pass < 2; pass++) {
    for (let d = 0; d < D; d++) {
      const prev = daily[(d - 1 + D) % D]
      trm = (1 - alpha) * prev + alpha * trm
      if (pass === 1) out[d] = trm
    }
  }
  return out
}

/** The adaptive temperatures for a running mean: comfort, maximum acceptable (category), upper limit (max + 4 K). */
export function adaptiveLimits(trm: number, category: ComfortCategory): { comfort_c: number; max_c: number; upper_c: number } {
  const k = CATEGORY_K[category]
  if (k == null) throw new ComfortError(`category must be I, II or III, not ${String(category)}`)
  const comfort_c = 0.33 * trm + 18.8
  const max_c = comfort_c + k
  return { comfort_c, max_c, upper_c: max_c + 4 }
}

/** Day of year (0-based) of 1 May and 30 September for a 365- or 366-day weather year. */
export const mayToSeptember = (days: number) => (days === 366 ? { from_day: 121, to_day: 273 } : { from_day: 120, to_day: 272 })

export interface AdaptiveInput {
  /** Operative temperature, °C, hourly for the weather year. */
  operative_c: ArrayLike<number>
  /** Outdoor dry bulb, °C, hourly, the same weather year as the run. */
  outdoor_c: ArrayLike<number>
  /** Occupancy weight 0..1 per hour: 1 occupied, 0.5 half the hour, 0 empty. */
  occupied: ArrayLike<number>
  category: ComfortCategory
  method: OverheatingMethod
  /** First and last day of the period, 0-based day of year, inclusive. Default 1 May to 30 September. */
  from_day?: number
  to_day?: number
}

export interface AdaptiveResult {
  method: OverheatingMethod
  category: ComfortCategory
  period: { from_day: number; to_day: number }
  /** Occupied hours in the period (weighted). */
  occupied_hours: number
  /** Occupied hours whose θrm was outside 10–30 °C (assessed with the same equation; reported). */
  hours_outside_adaptive_range: number
  criterion1: { hours: number; limit_hours: number; limit_basis: string; pass: boolean }
  criterion2: { worst_day_we: number; worst_day: number | null; days_over: number; pass: boolean }
  criterion3: { max_delta_k: number; hours_over: number; pass: boolean; note: string }
  /** Number of criteria failed (0–3). */
  failed_count: number
  /** TM52's verdict: fails when two or more criteria fail. */
  pass_tm52: boolean
  /** BB101 2018's verdict: criterion 1 must be met. */
  pass_bb101: boolean
  /** The verdict for `method`. */
  pass: boolean
  /** Highest operative temperature in an occupied hour of the period, and the hour. */
  max_operative_c: number
  max_operative_hour: number | null
  /** Hourly unrounded θop − θmax (NaN outside the period or when unoccupied), for charts. */
  hourly_delta_k: Float64Array
  /** Daily θrm and θmax, for charts. */
  daily_running_mean_c: Float64Array
  daily_max_c: Float64Array
}

/** TM52 rounds ΔT to the nearest whole degree (halves away from zero). */
const roundK = (x: number) => Math.sign(x) * Math.round(Math.abs(x))

export function assessAdaptive(inp: AdaptiveInput): AdaptiveResult {
  const n = checkHourly(inp.operative_c, 'operative temperature')
  if (checkHourly(inp.outdoor_c, 'outdoor temperature') !== n) throw new ComfortError('operative and outdoor temperatures differ in length')
  if (checkHourly(inp.occupied, 'occupancy') !== n) throw new ComfortError('occupancy differs in length from the temperatures')
  for (let i = 0; i < n; i++) if (inp.occupied[i] < 0 || inp.occupied[i] > 1) throw new ComfortError(`occupancy hour ${i} is outside 0..1`)
  if (inp.method !== 'tm52' && inp.method !== 'bb101') throw new ComfortError(`method must be tm52 or bb101, not ${String(inp.method)}`)
  const days = n / 24
  const def = mayToSeptember(days)
  const from_day = inp.from_day ?? def.from_day
  const to_day = inp.to_day ?? def.to_day
  if (!(Number.isInteger(from_day) && Number.isInteger(to_day) && from_day >= 0 && to_day < days && from_day <= to_day)) {
    throw new ComfortError(`the period must be whole days within the year, first ≤ last (got ${from_day}–${to_day})`)
  }
  const daily = dailyMeanOutdoor(inp.outdoor_c)
  const trm = runningMeanOutdoor(daily)
  const daily_max_c = new Float64Array(days)
  for (let d = 0; d < days; d++) daily_max_c[d] = adaptiveLimits(trm[d], inp.category).max_c

  const hourly_delta_k = new Float64Array(n).fill(NaN)
  let occ = 0, outside = 0, he = 0, worstWe = 0, worstDay: number | null = null, daysOver = 0, maxDt = -Infinity, over3 = 0
  let maxOp = -Infinity, maxOpHour: number | null = null
  for (let d = from_day; d <= to_day; d++) {
    let we = 0
    for (let h = 0; h < 24; h++) {
      const i = d * 24 + h
      const w = inp.occupied[i]
      if (!(w > 0)) continue
      occ += w
      if (trm[d] < 10 || trm[d] > 30) outside += w
      const op = inp.operative_c[i]
      if (op > maxOp) { maxOp = op; maxOpHour = i }
      const raw = op - daily_max_c[d]
      hourly_delta_k[i] = raw
      const dt = roundK(raw)
      if (dt >= 1) he += w
      if (dt > 0) we += w * dt
      if (dt > maxDt) maxDt = dt
      if (dt > 4) over3 += w
    }
    if (we > worstWe) { worstWe = we; worstDay = d }
    if (we > 6) daysOver++
  }
  const limit_hours = inp.method === 'bb101' ? 40 : 0.03 * occ
  const c1 = { hours: he, limit_hours, limit_basis: inp.method === 'bb101' ? 'BB101 (2018): 40 hours' : 'TM52: 3 % of occupied hours', pass: he <= limit_hours }
  const c2 = { worst_day_we: worstWe, worst_day: worstDay, days_over: daysOver, pass: daysOver === 0 }
  const c3 = { max_delta_k: occ > 0 ? maxDt : 0, hours_over: over3, pass: over3 === 0, note: 'TM52: ΔT shall not exceed 4 K (a rounded 4 K passes)' }
  const failed_count = [c1, c2, c3].filter((c) => !c.pass).length
  const pass_tm52 = failed_count < 2
  const pass_bb101 = c1.pass
  return {
    method: inp.method, category: inp.category, period: { from_day, to_day },
    occupied_hours: occ, hours_outside_adaptive_range: outside,
    criterion1: c1, criterion2: c2, criterion3: c3, failed_count, pass_tm52, pass_bb101,
    pass: inp.method === 'bb101' ? pass_bb101 : pass_tm52,
    max_operative_c: occ > 0 ? maxOp : NaN, max_operative_hour: maxOpHour,
    hourly_delta_k, daily_running_mean_c: trm, daily_max_c,
  }
}

/** Fixed-threshold count: occupied hours with θ above a fixed limit (e.g. TM59 bedrooms 26 °C, or 28 °C classrooms). */
export function hoursAbove(temp_c: ArrayLike<number>, occupied: ArrayLike<number>, limit_c: number): number {
  const n = checkHourly(temp_c, 'temperature')
  if (checkHourly(occupied, 'occupancy') !== n) throw new ComfortError('occupancy differs in length from the temperatures')
  let s = 0
  for (let i = 0; i < n; i++) if (occupied[i] > 0 && temp_c[i] > limit_c) s += occupied[i]
  return s
}
