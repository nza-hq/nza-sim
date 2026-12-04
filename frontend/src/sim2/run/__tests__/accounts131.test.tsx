/**
 * Brief 131: the accounts through the seam on the Bridgewater anchor (per storey, Denver TMY3).
 * - Regression: a document without `energy` gives the same systems figures as before and states carbon, cost and PV as not
 *   stated; adding `energy` changes no systems figure (it only reads them).
 * - Rule 9, integrand against display: carbon and cost lines carry every end-use kWh the systems engine counted; PV used
 *   on site plus exported equals the arrays' AC; peak lines sum to the peak.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EnergyAccounts } from '../EnergyAccounts'
import { parse as parseYaml } from 'yaml'
import { fromBuildingConfig } from '../../../thermal/schema/fromBuildingConfig'
import { ModelDocument } from '../../../thermal/schema/model'
import { MOS, readMos } from '../../../thermal/engine/__tests__/denver'
import { CONSTRUCTIONS } from '../library'
import { RUN_OPTIONS, simulate } from '../seam'
import type { WeatherChoice } from '../weather'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const FIXTURE = parseYaml(readFileSync(repo('validation/fixtures/bridgewater_anchor_v2.yaml'), 'utf8'))
const W = readMos(readFileSync(MOS))
const WEATHER: WeatherChoice = { weather: W, file_name: 'denver.mos', station: 'Denver', sha256: W.sha256, source: 'local' }

async function doc(): Promise<ModelDocument> {
  const d = (await fromBuildingConfig({
    building_config: structuredClone(FIXTURE.building_config), construction_choices: FIXTURE.construction_choices, comfort_band: FIXTURE.comfort_band,
    library_constructions: FIXTURE.library_constructions, weather: { file_name: 'x', file_hash: null }, building_id: 'b',
  }, { zoning: 'per_storey' })).document
  for (const r of d.library_refs) if (r.kind === 'construction') r.body_hash = CONSTRUCTIONS.find((c) => c.key === r.key)!.body_hash
  return ModelDocument.parse(d)
}
const ENERGY = {
  carbon: { source: 'test factors', kg_per_kwh: { electricity: 0.207, gas: 0.1829 }, export_kg_per_kwh: 0 },
  cost: { source: 'test tariff', tariffs: { electricity: { unit_p_per_kwh: 24.5, standing_p_per_day: 60 }, gas: { unit_p_per_kwh: 6.2, standing_p_per_day: 31 } }, export_p_per_kwh: 15 },
  pv: { arrays: [{ id: 'roof', tilt_deg: 30, azimuth_deg: 180, dc_kwp: 40, module_type: 'standard' as const, mounting: 'roof_mount' as const, system_losses_pct: 14, inverter_efficiency_pct: 96, dc_ac_ratio: 1.1 }] },
}

describe('Brief 131 accounts through the seam', async () => {
  const d0 = await doc()
  const a = simulate(d0, { weather: WEATHER, options: RUN_OPTIONS })
  const d1 = ModelDocument.parse({ ...structuredClone(d0), energy: ENERGY })
  const b = simulate(d1, { weather: WEATHER, options: RUN_OPTIONS })
  if (!a.ok || !b.ok || !a.summary.energy?.ok || !b.summary.energy?.ok) throw new Error('run failed')
  const ea = a.summary.energy, eb = b.summary.energy

  it('without `energy`: carbon, cost and PV not stated; peak shown; the document parses unchanged (no field added)', () => {
    expect('energy' in d0).toBe(false)
    expect(ea.accounts.carbon).toBeNull()
    expect(ea.accounts.cost).toBeNull()
    expect(ea.accounts.pv).toBeNull()
    expect(ea.accounts.peaks.electricity!.year.kw).toBeGreaterThan(0)
    expect(ea.accounts.peaks.grid_import).toBeNull()
  })
  it('adding `energy` changes no systems figure', () => {
    const strip = (e: typeof ea) => ({ ...e, accounts: undefined, hourly: e.hourly.map((l) => ({ ...l, w: Array.from(l.w) })) })
    expect(strip(eb)).toEqual(strip(ea))
    expect(b.summary.building).toEqual(a.summary.building)
  })
  it('Rule 9: carbon and cost lines carry every end-use kWh; PV self + export = AC; peak lines sum to the peak', () => {
    const c = eb.accounts.carbon, k = eb.accounts.cost, p = eb.accounts.pv
    if (!c?.ok || !k?.ok || !p?.ok) throw new Error(JSON.stringify([c, k, p]).slice(0, 1000))
    const tot = eb.end_uses.reduce((s, l) => s + l.kwh, 0)
    expect(Math.abs(c.lines.reduce((s, l) => s + l.kwh, 0) - tot)).toBeLessThan(1e-6 * tot)
    expect(Math.abs(k.lines.reduce((s, l) => s + l.kwh, 0) - tot)).toBeLessThan(1e-6 * tot)
    expect(Math.abs(p.self_kwh + p.export_kwh - p.ac_kwh)).toBeLessThan(1e-6 * p.ac_kwh)
    const elec = eb.by_fuel.find((f) => f.fuel === 'electricity')!.kwh
    expect(Math.abs(p.grid_import_kwh - (elec - p.self_kwh))).toBeLessThan(1e-6 * elec)
    expect(Math.abs(c.pv_self!.kwh - p.self_kwh)).toBeLessThan(1e-9 * p.ac_kwh)
    const sumC = c.lines.reduce((s, l) => s + l.kg, 0) + c.pv_self!.kg + c.pv_export!.kg
    expect(Math.abs(sumC - c.total_kg)).toBeLessThan(1e-9 * Math.abs(c.total_kg))
    const sumK = k.lines.reduce((s, l) => s + l.gbp, 0) + k.standing.reduce((s, l) => s + l.gbp, 0) + k.pv_self!.gbp + k.pv_export!.gbp
    expect(Math.abs(sumK - k.total_gbp)).toBeLessThan(1e-9 * Math.abs(k.total_gbp))
    for (const set of [eb.accounts.peaks.electricity!, eb.accounts.peaks.grid_import!]) {
      expect(Math.abs(set.year.lines.reduce((s, l) => s + l.kw, 0) - set.year.kw)).toBeLessThan(1e-9 * set.year.kw)
    }
    expect(eb.accounts.peaks.grid_import!.year.kw).toBeLessThanOrEqual(eb.accounts.peaks.electricity!.year.kw + 1e-9)
    expect(c.source).toBe('test factors')
    expect(p.method).toMatch(/PVWatts v5/)
  })
  it('the results block shows every line with its source and method, and says what is not stated', () => {
    const html = renderToStaticMarkup(<EnergyAccounts energy={eb} fuelWords={{}} endUseWords={{}} />)
    for (const t of ['Peak demand', 'hourly mean', 'Solar PV', 'PVWatts v5', 'Carbon', 'test factors', 'Running cost', 'test tariff', 'Standing charge', 'PV exported', 'PV used in the building', 'overshading']) expect(html).toContain(t)
    const none = renderToStaticMarkup(<EnergyAccounts energy={ea} fuelWords={{}} endUseWords={{}} />)
    expect(none).toContain('No PV arrays stated')
    expect(none).toContain('No carbon factors stated')
    expect(none).toContain('No tariffs stated')
  })
  it('a refused PV array holds carbon and cost back, by path', () => {
    const d2 = ModelDocument.parse({ ...structuredClone(d0), energy: { ...ENERGY, pv: { arrays: [{ ...ENERGY.pv.arrays[0], dc_kwp: null }] } } })
    const r = simulate(d2, { weather: WEATHER, options: RUN_OPTIONS })
    if (!r.ok || !r.summary.energy?.ok) throw new Error()
    const acc = r.summary.energy.accounts
    expect(acc.pv?.ok).toBe(false)
    expect(!acc.pv?.ok && acc.pv?.missing[0].path).toBe('energy.pv.arrays[0].dc_kwp')
    expect(acc.carbon?.ok).toBe(false)
    expect(acc.cost?.ok).toBe(false)
  })
})
