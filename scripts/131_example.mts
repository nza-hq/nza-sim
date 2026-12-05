/**
 * Brief 131: the worked example community centre (docs/examples/community_centre.plan.json, as drawn) through the run
 * seam with carbon, cost, peak demand and a roof PV array, on any EPW (London St James's Park TMYx for the record; not
 * committed). Factors: today's tool's data/carbonFactors.js (through the editor's "Use today's factors"). PV: PVWatts
 * defaults. Tariff: an ILLUSTRATIVE tariff typed for this example only (no tariff is bundled), labelled as such.
 *
 * Run from frontend/:  npx vite-node ../scripts/131_example.mts <weather.epw> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { carbonFromToday, pvDefaults } from '../frontend/src/sim2/geometry/energy'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { simulate } from '../frontend/src/sim2/run/seam'

const root = path.resolve(__dirname, '..')
const fx = JSON.parse(readFileSync(path.join(root, 'docs/examples/community_centre.plan.json'), 'utf8'))
const [epw, outPath] = process.argv.slice(2)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw)), path.basename(epw), 'local')
const built = buildDocument(upgradePlan(structuredClone(fx.plan)) as any)
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const base: any = structuredClone(built.doc)
const today = carbonFromToday()
const d = structuredClone(base)
const pv = pvDefaults()
d.energy = {
  carbon: { source: today.source, kg_per_kwh: today.kg_per_kwh, export_kg_per_kwh: 0 },
  cost: { source: 'Illustrative tariff for this worked example only (not a published rate)', tariffs: { electricity: { unit_p_per_kwh: 24.5, standing_p_per_day: 60 }, gas: { unit_p_per_kwh: 6.2, standing_p_per_day: 31 } }, export_p_per_kwh: 15 },
  pv: { arrays: [{ id: 'roof', label: 'South roof', dc_kwp: 20, tilt_deg: 30, azimuth_deg: 180, module_type: 'standard', mounting: 'roof_mount', system_losses_pct: pv.system_losses_pct, inverter_efficiency_pct: pv.inverter_efficiency_pct, dc_ac_ratio: pv.dc_ac_ratio, default_from: pv.default_from }] },
}
const noPv = structuredClone(d); delete noPv.energy.pv
const t0 = Date.now()
const a = simulate(base, { weather }), b = simulate(noPv, { weather }), c = simulate(d, { weather })
const ms = Date.now() - t0
const pick = (r: any) => {
  if (!r.ok || !r.summary.energy?.ok) throw new Error(JSON.stringify(r.ok ? r.summary.energy : r.missing).slice(0, 2000))
  const e = r.summary.energy, acc = e.accounts
  return {
    eui: +e.eui_kwh_per_m2.toFixed(1), total_kwh: Math.round(e.total_kwh), by_fuel: e.by_fuel.map((f: any) => [f.fuel, Math.round(f.kwh)]),
    peak_electricity_kw: acc.peaks.electricity && { kw: +acc.peaks.electricity.year.kw.toFixed(1), when: [acc.peaks.electricity.year.month, acc.peaks.electricity.year.day, acc.peaks.electricity.year.hour], lines: acc.peaks.electricity.year.lines.map((l: any) => [l.what, +l.kw.toFixed(2)]) },
    peak_gas_kw: acc.peaks.gas && { kw: +acc.peaks.gas.year.kw.toFixed(1), when: [acc.peaks.gas.year.month, acc.peaks.gas.year.day, acc.peaks.gas.year.hour] },
    peak_grid_kw: acc.peaks.grid_import && +acc.peaks.grid_import.year.kw.toFixed(1),
    pv: acc.pv?.ok ? { ac_kwh: Math.round(acc.pv.ac_kwh), self_kwh: Math.round(acc.pv.self_kwh), export_kwh: Math.round(acc.pv.export_kwh), grid_import_kwh: Math.round(acc.pv.grid_import_kwh) } : acc.pv,
    carbon: acc.carbon?.ok ? { total_t: +(acc.carbon.total_kg / 1000).toFixed(2), kg_m2: +acc.carbon.kg_per_m2.toFixed(1), by_fuel: acc.carbon.by_fuel.map((f: any) => [f.fuel, Math.round(f.kg)]) } : acc.carbon,
    cost: acc.cost?.ok ? { total_gbp: Math.round(acc.cost.total_gbp), gbp_m2: +acc.cost.gbp_per_m2.toFixed(2), by_fuel: acc.cost.by_fuel.map((f: any) => [f.fuel, Math.round(f.gbp)]) } : acc.cost,
  }
}
const out = { weather: weather.file_name, floor_m2: Math.round(c.ok ? c.summary.building.floor_m2 : 0), as_drawn: pick(a), with_factors_and_tariff: pick(b), with_pv_20kwp: pick(c), run_ms_three_runs: ms }
console.log(JSON.stringify(out, null, 1))
writeFileSync(outPath, JSON.stringify(out, null, 1))
