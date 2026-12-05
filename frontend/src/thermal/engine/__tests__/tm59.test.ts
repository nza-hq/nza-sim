import { describe, expect, it } from 'vitest'
import { assessTm59, tm59Night, tm59Occupied } from '../tm59'

const flat = (v: number) => new Float64Array(8760).fill(v)

describe('TM59 (3 Dec 2026, student tower)', () => {
  it('TM59 occupied hours: bedrooms all day, living rooms 09:00–22:00; nights 22:00–07:00', () => {
    expect(tm59Occupied('bedroom').reduce((a, b) => a + b, 0)).toBe(8760)
    expect(tm59Occupied('living').reduce((a, b) => a + b, 0)).toBe(13 * 365)
    expect(tm59Night().reduce((a, b) => a + b, 0)).toBe(9 * 365)
  })

  it('Criterion B: 32 night hours above 26 °C pass, 33 fail (1 % of 3,285)', () => {
    for (const [n, pass] of [[32, true], [33, false]] as const) {
      const op = flat(20)
      // n night hours at 27 °C, in January (no effect on Criterion A, which is May–September).
      let k = 0
      for (let i = 0; i < 8760 && k < n; i++) if (i % 24 >= 22 || i % 24 < 7) { op[i] = 27; k++ }
      const r = assessTm59({ operative_c: op, outdoor_c: flat(10), kind: 'bedroom', ventilation: 'natural' })
      expect(r.b!.hours).toBe(n)
      expect(r.b!.pass).toBe(pass)
      expect(r.a.pass).toBe(true)
    }
  })

  it('Criterion A by hand: with θrm 15 °C, θmax = 0.33·15 + 21.8 = 26.75; a 27 °C room passes (ΔT rounds to 0), a 28 °C room fails', () => {
    // θrm = 15 everywhere: θmax = 26.75. 27 °C gives ΔT 0.25 → 0: passes. 28 °C: ΔT 1.25 → 1 every hour: fails.
    expect(assessTm59({ operative_c: flat(27), outdoor_c: flat(15), kind: 'living', ventilation: 'natural' }).a.pass).toBe(true)
    const r = assessTm59({ operative_c: flat(28), outdoor_c: flat(15), kind: 'living', ventilation: 'natural' })
    expect(r.a.pass).toBe(false)
    expect(r.a.occupied_hours).toBe(13 * 153)
    expect(r.a.hours).toBe(13 * 153)
  })

  it('mechanically ventilated: 26 °C for 3 % of occupied hours, all year; corridors 28 °C for 3 %', () => {
    const op = flat(20)
    for (let i = 0; i < 262; i++) op[i * 24 + 12] = 26.5  // 262 of 8,760 = 2.99 %
    expect(assessTm59({ operative_c: op, outdoor_c: flat(10), kind: 'bedroom', ventilation: 'mechanical' }).pass).toBe(true)
    op[263 * 24 + 12] = 26.5; op[264 * 24 + 12] = 26.5
    expect(assessTm59({ operative_c: op, outdoor_c: flat(10), kind: 'bedroom', ventilation: 'mechanical' }).pass).toBe(false)
    expect(assessTm59({ operative_c: flat(28.5), outdoor_c: flat(10), kind: 'corridor', ventilation: 'natural' }).pass).toBe(false)
  })
})
