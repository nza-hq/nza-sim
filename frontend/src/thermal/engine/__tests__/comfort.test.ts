import { describe, expect, it } from 'vitest'
import { adaptiveLimits, assessAdaptive, ComfortError, dailyMeanOutdoor, hoursAbove, mayToSeptember, runningMeanOutdoor } from '../comfort'

const N = 8760
const fill = (v: number) => new Float64Array(N).fill(v)
/** Occupied 09:00–15:00 every day (6 h), the hours a hand count can follow. */
const sixHours = () => { const o = new Float64Array(N); for (let d = 0; d < 365; d++) for (let h = 9; h < 15; h++) o[d * 24 + h] = 1; return o }

describe('running mean (BS EN 15251 / TM52, α 0.8)', () => {
  it('is the outdoor temperature when that never changes', () => {
    const trm = runningMeanOutdoor(dailyMeanOutdoor(fill(15)))
    for (const t of trm) expect(t).toBeCloseTo(15, 12)
  })
  it('follows the recursion by hand after a step: 10 °C then 20 °C from day 100', () => {
    const out = new Float64Array(N)
    for (let i = 0; i < N; i++) out[i] = i < 100 * 24 ? 10 : 20
    const trm = runningMeanOutdoor(dailyMeanOutdoor(out))
    // Day 99 has seen 99 days of 10 °C after a seed of 20 °C (the end of the wrapped year): 10 + 10·0.8^99 ≈ 10.
    expect(trm[100]).toBeCloseTo(10, 6) // uses day 99 (10 °C)
    expect(trm[101]).toBeCloseTo(0.2 * 20 + 0.8 * 10, 6) // 12
    expect(trm[102]).toBeCloseTo(0.2 * 20 + 0.8 * 12, 6) // 13.6
  })
})

describe('adaptive limits', () => {
  it('θcomf = 0.33θrm + 18.8, category II +3 K, upper +4 K more', () => {
    const l = adaptiveLimits(15, 'II')
    expect(l.comfort_c).toBeCloseTo(23.75, 10)
    expect(l.max_c).toBeCloseTo(26.75, 10)
    expect(l.upper_c).toBeCloseTo(30.75, 10)
    expect(adaptiveLimits(15, 'III').max_c).toBeCloseTo(27.75, 10)
    expect(adaptiveLimits(15, 'I').max_c).toBeCloseTo(25.75, 10)
  })
})

describe('the three criteria, by hand', () => {
  const p = mayToSeptember(365) // 153 days
  it('ΔT 1.25 K rounds to 1: every occupied hour counts for He; We = 6 a day passes; ΔT 1 passes criterion 3', () => {
    const r = assessAdaptive({ operative_c: fill(28), outdoor_c: fill(15), occupied: sixHours(), category: 'II', method: 'bb101' })
    expect(r.occupied_hours).toBe(153 * 6)
    expect(r.criterion1.hours).toBe(918)
    expect(r.criterion1.limit_hours).toBe(40)
    expect(r.criterion1.pass).toBe(false)
    expect(r.criterion2.worst_day_we).toBe(6)
    expect(r.criterion2.pass).toBe(true)
    expect(r.criterion3.max_delta_k).toBe(1)
    expect(r.failed_count).toBe(1)
    expect(r.pass_bb101).toBe(false) // BB101: criterion 1 must be met
    expect(r.pass_tm52).toBe(true) // TM52: fails only on two
    expect(r.period).toEqual(p)
  })
  it('ΔT 0.45 K rounds to 0: nothing counts', () => {
    const r = assessAdaptive({ operative_c: fill(27.2), outdoor_c: fill(15), occupied: sixHours(), category: 'II', method: 'tm52' })
    expect(r.criterion1.hours).toBe(0)
    expect(r.criterion2.worst_day_we).toBe(0)
    expect(r.pass).toBe(true)
  })
  it('ΔT 3.55 K rounds to 4: We 24 fails, criterion 3 passes at 4 (shall not exceed), so TM52 fails on two', () => {
    const r = assessAdaptive({ operative_c: fill(30.3), outdoor_c: fill(15), occupied: sixHours(), category: 'II', method: 'tm52' })
    expect(r.criterion1.limit_hours).toBeCloseTo(0.03 * 918, 10)
    expect(r.criterion2.worst_day_we).toBe(24)
    expect(r.criterion2.days_over).toBe(153)
    expect(r.criterion3.max_delta_k).toBe(4)
    expect(r.criterion3.pass).toBe(true)
    expect(r.failed_count).toBe(2)
    expect(r.pass).toBe(false)
  })
  it('ΔT 4.6 K rounds to 5: criterion 3 fails', () => {
    const r = assessAdaptive({ operative_c: fill(31.35), outdoor_c: fill(15), occupied: sixHours(), category: 'II', method: 'tm52' })
    expect(r.criterion3.max_delta_k).toBe(5)
    expect(r.criterion3.pass).toBe(false)
    expect(r.failed_count).toBe(3)
  })
  it('a half-occupied hour counts half (09:00–15:30)', () => {
    const o = sixHours(); for (let d = 0; d < 365; d++) o[d * 24 + 15] = 0.5
    const r = assessAdaptive({ operative_c: fill(28), outdoor_c: fill(15), occupied: o, category: 'II', method: 'bb101' })
    expect(r.occupied_hours).toBe(153 * 6.5)
    expect(r.criterion2.worst_day_we).toBe(6.5)
    expect(r.criterion2.pass).toBe(false)
  })
  it('only May to September counts', () => {
    const op = fill(20); op[50 * 24 + 10] = 40 // February
    const r = assessAdaptive({ operative_c: op, outdoor_c: fill(15), occupied: sixHours(), category: 'II', method: 'bb101' })
    expect(r.criterion1.hours).toBe(0)
  })
  it('counts occupied hours whose running mean is below 10 °C', () => {
    const r = assessAdaptive({ operative_c: fill(20), outdoor_c: fill(8), occupied: sixHours(), category: 'II', method: 'bb101' })
    expect(r.hours_outside_adaptive_range).toBe(918)
  })
  it('refuses bad input loudly', () => {
    expect(() => assessAdaptive({ operative_c: new Float64Array(10), outdoor_c: fill(15), occupied: sixHours(), category: 'II', method: 'bb101' })).toThrow(ComfortError)
    expect(() => assessAdaptive({ operative_c: fill(20), outdoor_c: fill(15), occupied: fill(2), category: 'II', method: 'bb101' })).toThrow(ComfortError)
  })
  it('fixed threshold hours', () => {
    expect(hoursAbove(fill(27), sixHours(), 26)).toBe(365 * 6)
  })
})
