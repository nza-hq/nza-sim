/**
 * Brief 139 referee (a): the morphing formulas of Belcher, Hacker & Powell (2005) worked by hand.
 *
 * A generated EPW (a test input, not a result) whose dry bulb is 10 + month + a triangle wave of −6 … +6 K, so each
 * month's mean is 10 + m, its mean daily maximum 16 + m and minimum 4 + m (range 12 K): every number below is hand
 * arithmetic. The deltas are TEST DELTAS, NOT A CLIMATE PROJECTION. With NZA_LONDON_EPW set (London TMYx, not committed)
 * the A2–A5 gates are also run on that file.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseEpw } from '../epw'
import { ChangeFactors, dewPointOf, morphEpw, morphWeather, MorphError, rhOf, saturationPa } from '../morph'

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
/** The triangle: −6 at 03:00 (EPW hour 3), +6 at 15:00, integer steps; sums to 0 over a day. */
const tri = (hr: number) => { const d = (hr - 3 + 24) % 24; return d <= 12 ? -6 + d : 6 - (d - 12) }

function makeEpw(): string {
  const head = [
    'LOCATION,Testville,ENG,GBR,Test,000000,51.5,-0.1,0.0,5.0',
    'DESIGN CONDITIONS,0', 'TYPICAL/EXTREME PERIODS,0', 'GROUND TEMPERATURES,0',
    'HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0', 'COMMENTS 1,test', 'COMMENTS 2,test', 'DATA PERIODS,1,1,Data,Sunday, 1/ 1,12/31',
  ]
  const rows: string[] = []
  for (let m = 1; m <= 12; m++) for (let d = 1; d <= MONTH_DAYS[m - 1]; d++) for (let hr = 1; hr <= 24; hr++) {
    const day = hr >= 7 && hr <= 18
    const f = ['2020', String(m), String(d), String(hr), '60', 'A7A7A7A7*0?9?9?9?9?9?9?9A7A7A7A7A7A7*0*0E8*0*0',
      String(10 + m + tri(hr)), '5.0', '70', '101000', '0', '0', '300',
      day ? '400' : '0', day ? '500' : '0', day ? '150' : '0', day ? '40000' : '0', day ? '45000' : '0', day ? '16000' : '0', day ? '5000' : '9999',
      '180', '4.00', '6', '4', '9999', '99999', '9', '999999999', '0', '0.1', '0', '88', '0.16', '0', '1']
    rows.push(f.join(','))
  }
  return [...head, ...rows].join('\r\n') + '\r\n'
}
const bytes = (s: string) => new TextEncoder().encode(s)

const season = (m: number) => (m === 11 || m <= 1 ? 1.5 : m >= 5 && m <= 7 ? 2.5 : 2.0)  // 0-based month
/** The brief's test deltas (labelled: not a climate projection). */
export const TEST_FACTORS: ChangeFactors = {
  source: 'Brief 139 test deltas, not a climate projection', scenario: 'test', period: 'test',
  months: Array.from({ length: 12 }, (_, m) => ({ dt_mean_k: season(m), dt_max_k: season(m) + 0.5, dt_min_k: season(m) - 0.5, rh_points: -3, solar_pct: 4, wind_pct: -2 })),
}

describe('Brief 139 (a): morphing by hand', () => {
  it('A1: three hours worked by hand', async () => {
    const w = await parseEpw(bytes(makeEpw()))
    const r = morphWeather(w, TEST_FACTORS)
    // January: mean 11, mean daily max 17, min 5, range 12. ΔT 1.5, ΔTmax 2, ΔTmin 1 → α = 1/12.
    expect(r.months[0].mean_c).toBe(11)
    expect(r.months[0].mean_daily_max_c).toBe(17)
    expect(r.months[0].mean_daily_min_c).toBe(5)
    expect(r.months[0].alpha).toBeCloseTo(1 / 12, 12)
    // Jan 1 hour 15: dbt0 = 17 → 17 + 1.5 + (1/12)(17 − 11) = 19.0
    expect(r.hours.dry_bulb[14]).toBeCloseTo(19.0, 9)
    // July 1 hour 3 (index 181 days × 24 + 2): dbt0 = 17 − 6 = 11, mean 17, ΔT 2.5, α = 1/12 → 11 + 2.5 − 0.5 = 13.0
    const july = (31 + 28 + 31 + 30 + 31 + 30) * 24 + 2
    expect(w.hours.dry_bulb[july]).toBe(11)
    expect(r.hours.dry_bulb[july]).toBeCloseTo(13.0, 9)
    // April 10 hour 9: dbt0 = 14 + tri(9) = 14 + 0 = 14 = mean → 14 + 2.0 = 16.0 (no stretch at the mean)
    const apr = (31 + 28 + 31 + 9) * 24 + 8
    expect(w.hours.dry_bulb[apr]).toBe(14)
    expect(r.hours.dry_bulb[apr]).toBeCloseTo(16.0, 9)
  })

  it('A2/A3: each month mean = original + ΔT; mean daily range grows by ΔTmax − ΔTmin', async () => {
    const text = makeEpw()
    const w = await parseEpw(bytes(text))
    const r = morphWeather(w, TEST_FACTORS)
    const out = await morphEpw(bytes(text), TEST_FACTORS)
    const m2 = await parseEpw(bytes(out.text))
    for (let m = 0; m < 12; m++) {
      let s = 0, s2 = 0, n = 0
      for (let i = 0; i < w.hours.count; i++) if (w.hours.month[i] === m + 1) { s += r.hours.dry_bulb[i]; s2 += m2.hours.dry_bulb[i]; n++ }
      expect(Math.abs(s / n - (10 + m + 1 + season(m)))).toBeLessThan(1e-9)
      expect(Math.abs(s2 / n - (10 + m + 1 + season(m)))).toBeLessThan(0.005)
      // range: 12·(1 + α) = 12 + 1
      let dmax = 0, dmin = 0, days = 0
      for (let i = 0; i < w.hours.count; i += 24) if (w.hours.month[i] === m + 1) {
        const d = Array.from(r.hours.dry_bulb.slice(i, i + 24)); dmax += Math.max(...d); dmin += Math.min(...d); days++
      }
      expect(Math.abs((dmax - dmin) / days - 13)).toBeLessThan(1e-9)
    }
  })

  it('A4: RH shifted and held; the dew point written agrees with it', async () => {
    // Magnus by hand: 20 °C, 50 % → p_sat = 610.94·exp(17.625·20/263.04) = 610.94·3.8195 = 2,333.4 Pa, p_v 1,166.7 Pa,
    // ln(p_v/610.94) = 0.64694, dew point = 243.04·0.64694/(17.625 − 0.64694) = 9.261 °C.
    expect(saturationPa(20)).toBeCloseTo(2333.44, 1)
    expect(dewPointOf(20, 50)).toBeCloseTo(9.26, 2)
    expect(rhOf(20, dewPointOf(20, 50))).toBeCloseTo(50, 9)
    const text = makeEpw()
    const out = await morphEpw(bytes(text), TEST_FACTORS)
    const m2 = await parseEpw(bytes(out.text))
    for (let i = 0; i < m2.hours.count; i += 97) {
      expect(m2.hours.relative_humidity[i]).toBeCloseTo(67, 9)
      expect(Math.abs(rhOf(m2.hours.dry_bulb[i], m2.hours.dew_point[i]) - 67)).toBeLessThan(0.5)
    }
    // Held to 100: +40 points on 70 %.
    const wet = { ...TEST_FACTORS, months: TEST_FACTORS.months.map((m) => ({ ...m, rh_points: 40 })) }
    expect(morphWeather(await parseEpw(bytes(text)), wet).hours.relative_humidity[0]).toBe(100)
  })

  it('A5/A6: sun stretched by one factor (split kept), wind stretched', async () => {
    const text = makeEpw()
    const out = await morphEpw(bytes(text), TEST_FACTORS)
    const w = await parseEpw(bytes(text)), m2 = await parseEpw(bytes(out.text))
    const i = 12  // hour 13, daytime
    expect(m2.hours.global_horizontal[i]).toBeCloseTo(416, 9)
    expect(m2.hours.direct_normal[i]).toBeCloseTo(520, 9)
    expect(m2.hours.diffuse_horizontal[i]).toBeCloseTo(156, 9)
    expect(m2.hours.global_horizontal[i] - m2.hours.diffuse_horizontal[i]).toBeCloseTo((w.hours.global_horizontal[i] - w.hours.diffuse_horizontal[i]) * 1.04, 9)
    expect(m2.hours.wind_speed[i]).toBeCloseTo(3.92, 9)
    // Missing codes stay: zenith luminance 9999 at night.
    expect(out.text.split('\r\n')[8].split(',')[19]).toBe('9999')
    // The W/m² form: +20 W/m² on a mean of 400·12/24 = 200 → f = 1.1.
    const wm2 = { ...TEST_FACTORS, months: TEST_FACTORS.months.map((m) => ({ ...m, solar_pct: null, solar_wm2: 20 })) }
    expect(morphWeather(w, wm2).months[0].solar_factor).toBeCloseTo(1.1, 12)
  })

  it('refuses what is not stated, by path', async () => {
    const w = await parseEpw(bytes(makeEpw()))
    expect(() => morphWeather(w, { ...TEST_FACTORS, source: ' ' })).toThrow(MorphError)
    expect(() => morphWeather(w, { ...TEST_FACTORS, months: TEST_FACTORS.months.slice(0, 11) })).toThrow(/months: twelve months/)
    const half = { ...TEST_FACTORS, months: TEST_FACTORS.months.map((m, i) => (i === 3 ? { ...m, dt_min_k: null } : m)) }
    expect(() => morphWeather(w, half)).toThrow(/months\[3\]\.dt_min_k/)
    // No max/min stated: a pure shift (α = 0).
    const shift = { ...TEST_FACTORS, months: TEST_FACTORS.months.map((m) => ({ dt_mean_k: m.dt_mean_k })) }
    const r = morphWeather(w, shift)
    expect(r.months.every((m) => m.alpha === 0)).toBe(true)
    expect(r.hours.dry_bulb[14]).toBeCloseTo(18.5, 12)
    expect(r.notes.join(' ')).toMatch(/shifted by the mean change only/)
  })
})

const LONDON = process.env.NZA_LONDON_EPW ?? ''
describe.skipIf(!LONDON || !fs.existsSync(LONDON))('Brief 139 (a) on London TMYx (local file, not committed)', () => {
  it('A2, A4, A5 on the real file', async () => {
    const b = new Uint8Array(fs.readFileSync(LONDON))
    const w = await parseEpw(b)
    const out = await morphEpw(b, TEST_FACTORS)
    const m2 = await parseEpw(bytes(out.text))
    const s0 = new Float64Array(12), s1 = new Float64Array(12), n = new Float64Array(12)
    let worstRh = 0, g0 = 0, g1 = 0, d0 = 0, d1 = 0
    for (let i = 0; i < w.hours.count; i++) {
      const m = w.hours.month[i] - 1
      s0[m] += w.hours.dry_bulb[i]; s1[m] += m2.hours.dry_bulb[i]; n[m]++
      worstRh = Math.max(worstRh, Math.abs(rhOf(m2.hours.dry_bulb[i], m2.hours.dew_point[i]) - m2.hours.relative_humidity[i]))
      g0 += w.hours.global_horizontal[i]; g1 += m2.hours.global_horizontal[i]; d0 += w.hours.diffuse_horizontal[i]; d1 += m2.hours.diffuse_horizontal[i]
    }
    for (let m = 0; m < 12; m++) expect(Math.abs(s1[m] / n[m] - s0[m] / n[m] - season(m))).toBeLessThan(0.005)
    expect(worstRh).toBeLessThan(0.5)
    expect(Math.abs(g1 / g0 - 1.04)).toBeLessThan(1e-3)
    expect(Math.abs(d1 / d0 - 1.04)).toBeLessThan(1e-3)
  })
})
