/**
 * Brief 139: future weather through the seam. The pasted table, the label on every result, the regression (no future
 * weather: today's numbers, A7), and a morphed year reaching the run and the instant estimate. Weather is the committed
 * Denver TMY3 (a test input) written out as an EPW; the deltas are TEST DELTAS, NOT A CLIMATE PROJECTION.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { fromBuildingConfig } from '../../../thermal/schema/fromBuildingConfig'
import { ModelDocument } from '../../../thermal/schema/model'
import { MOS, readMos } from '../../../thermal/engine/__tests__/denver'
import type { ChangeFactors } from '../../../thermal/engine/morph'
import type { Weather } from '../../../thermal/engine/types'
import { CONSTRUCTIONS } from '../library'
import { instantEstimate, simulate } from '../seam'
import { morphedWeatherBytes, weatherFromBytes, weatherLabel, type WeatherChoice } from '../weather'
import { parseFactorTable } from '../futureWeather'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const FIXTURE = parseYaml(readFileSync(repo('validation/fixtures/bridgewater_anchor_v2.yaml'), 'utf8'))
const W = readMos(readFileSync(MOS))

/** The Denver year as EPW text (test input), every field the parser reads. */
function epwOf(w: Weather): Uint8Array {
  const hd = w.header, h = w.hours
  const head = [
    `LOCATION,${hd.city},${hd.region},${hd.country},${hd.source},${hd.wmo},${hd.latitude},${hd.longitude},${hd.time_zone},${hd.elevation}`,
    'DESIGN CONDITIONS,0', 'TYPICAL/EXTREME PERIODS,0', 'GROUND TEMPERATURES,0', 'HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0',
    'COMMENTS 1,test', 'COMMENTS 2,test', 'DATA PERIODS,1,1,Data,Sunday, 1/ 1,12/31',
  ]
  const rows: string[] = []
  for (let i = 0; i < h.count; i++) {
    rows.push(['1999', h.month[i], h.day[i], h.hour[i], 60, '?', h.dry_bulb[i], h.dew_point[i], h.relative_humidity[i], h.pressure[i], 0, 0, 9999,
      h.global_horizontal[i], h.direct_normal[i], h.diffuse_horizontal[i], 0, 0, 0, 0, h.wind_direction[i], h.wind_speed[i], h.total_sky_cover[i], h.opaque_sky_cover[i],
      9999, 99999, 9, 999999999, 0, 0.1, 0, 88, 0.16, 0, 1].join(','))
  }
  return new TextEncoder().encode([...head, ...rows].join('\n') + '\n')
}

const season = (m: number) => (m === 11 || m <= 1 ? 1.5 : m >= 5 && m <= 7 ? 2.5 : 2.0)
const TEST: ChangeFactors = {
  source: 'Brief 139 test deltas, not a climate projection', scenario: 'test', period: 'test',
  months: Array.from({ length: 12 }, (_, m) => ({ dt_mean_k: season(m), dt_max_k: season(m) + 0.5, dt_min_k: season(m) - 0.5, rh_points: -3, solar_pct: 4, wind_pct: -2 })),
}

async function doc(): Promise<any> {
  const d = (await fromBuildingConfig({
    building_config: structuredClone(FIXTURE.building_config), construction_choices: FIXTURE.construction_choices, comfort_band: FIXTURE.comfort_band,
    library_constructions: FIXTURE.library_constructions, weather: { file_name: 'x', file_hash: null }, building_id: 'b',
  }, { zoning: 'per_storey' })).document
  for (const r of d.library_refs) if (r.kind === 'construction') r.body_hash = CONSTRUCTIONS.find((c) => c.key === r.key)!.body_hash
  return d
}

describe('Brief 139: the pasted change-factor table', () => {
  it('reads months by name or number, tabs or commas; a blank is not stated', () => {
    const rows = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, i) => `${i % 2 ? i + 1 : m}\t${1 + i / 10}\t\t\t-2`)
    const t = parseFactorTable(['month\tdt_mean_k\tdt_max_k\tdt_min_k\trh_points', ...rows].join('\n'))
    expect(t).toHaveLength(12)
    expect(t[3]).toEqual({ dt_mean_k: 1.3, dt_max_k: null, dt_min_k: null, rh_points: -2 })
  })
  it('refuses what it cannot read, by line and column', () => {
    expect(() => parseFactorTable('month,dt_mean_k\nJan,1')).toThrow(/no line for feb/)
    expect(() => parseFactorTable('month,dt_mean,x\nJan,1')).toThrow(/header column 2 "dt_mean"/)
    expect(() => parseFactorTable('month,dt_mean_k\nJan,warm')).toThrow(/line 2, dt_mean_k: "warm"/)
    expect(() => parseFactorTable('month,dt_mean_k\nJan,1\njan,2')).toThrow(/jan is given twice/)
  })
})

describe('Brief 139: the label and the regression', () => {
  it('labels', () => {
    expect(weatherLabel({ file_name: 'a.epw' })).toBe('weather: a.epw')
    expect(weatherLabel({ file_name: 'a.epw', future: { kind: 'stated', stated: 'CIBSE TM49 DSY1 2050s' } })).toBe('weather: a.epw (future weather file: CIBSE TM49 DSY1 2050s)')
    expect(weatherLabel({ file_name: 'a.epw', future: { kind: 'morphed', method: 'Belcher, Hacker & Powell (2005) shift and stretch', base_file: 'a.epw', base_sha256: '', factors: { ...TEST, source: 'UKCP18', scenario: 'RCP8.5 p50', period: '2050s' }, notes: [] } }))
      .toBe('weather: a.epw morphed by UKCP18, RCP8.5 p50, 2050s')
  })

  it('A7: no future weather gives exactly today\'s choice and numbers', async () => {
    const bytes = epwOf(W)
    const c = await weatherFromBytes(bytes, 'denver.epw', 'local')
    expect(c.future).toBeNull()
    const legacy: WeatherChoice = { weather: c.weather, file_name: c.file_name, station: c.station, sha256: c.sha256, source: 'local' }  // as built before Brief 139
    const d = await doc()
    const a = simulate(d, { weather: legacy }), b = simulate(d, { weather: c })
    if (!a.ok || !b.ok) throw new Error('missing')
    expect(b.summary.building).toEqual(a.summary.building)
    expect(b.summary.method_notes).toEqual(a.summary.method_notes)
    expect(a.summary.method_notes.join(' ')).not.toMatch(/Future weather/)
    expect(a.summary.weather.label).toBe('weather: denver.epw')
  }, 60_000)

  it('a morphed year reaches the run and the estimate, labelled; a stated future file is labelled', async () => {
    const bytes = epwOf(W)
    const m = await morphedWeatherBytes(bytes, 'denver.epw', TEST)
    const fut = await weatherFromBytes(m.bytes, 'denver.epw', 'local', m.future)
    const base = await weatherFromBytes(bytes, 'denver.epw', 'local')
    const d = await doc()
    const a = simulate(d, { weather: base }), b = simulate(d, { weather: fut })
    if (!a.ok || !b.ok) throw new Error('missing')
    expect(b.summary.weather.label).toBe('weather: denver.epw morphed by Brief 139 test deltas, not a climate projection, test, test')
    expect(b.summary.method_notes.join(' ')).toMatch(/Future weather\. Method: Belcher, Hacker & Powell \(2005\)/)
    expect(b.summary.building.heating_kwh).toBeLessThan(a.summary.building.heating_kwh)
    expect(b.summary.building.cooling_kwh).toBeGreaterThan(a.summary.building.cooling_kwh)
    const ie = instantEstimate(ModelDocument.parse(d), { weather: fut })
    if (!ie.ok) throw new Error('missing')
    expect(ie.estimate.weather_label).toBe(b.summary.weather.label)
    const stated = await weatherFromBytes(bytes, 'LON_DSY1_2050High50.epw', 'local', { kind: 'stated', stated: 'CIBSE TM49 London DSY1 2050s high 50th' })
    expect(weatherLabel(stated)).toBe('weather: LON_DSY1_2050High50.epw (future weather file: CIBSE TM49 London DSY1 2050s high 50th)')
    await expect(weatherFromBytes(bytes, 'x.epw', 'local', { kind: 'stated', stated: ' ' })).rejects.toThrow(/say what this future weather file is/)
  }, 120_000)
})
