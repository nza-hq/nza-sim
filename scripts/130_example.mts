/**
 * Brief 130 example: the community centre's air source heat pump (docs/examples/community_centre.plan.json, "heating_y_ashp":
 * SCOP 3.2, flow 45 °C) run as today, and with the library curve (Ruhnau et al. 2019 ASHP) at its design flow, through
 * the app's own path (buildDocument → simulate). Reports the heat pump's heat, electricity, seasonal figure, peak hourly
 * electricity and the coldest month's electricity, so the change in the hourly shape is seen.
 *
 * The capacity (kW) is not in the plan; each one given is run, so the effect of sizing on cycling is seen.
 * Run from frontend/:  npx vite-node ../scripts/130_example.mts <community_centre.plan.json> <weather.epw> <out.json> <capacity_kw>...
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { simulate } from '../frontend/src/sim2/run/seam'
import type { SystemsResults } from '../frontend/src/thermal/engine/systems'

const [planPath, epw, outPath, ...caps] = process.argv.slice(2)
const fx = JSON.parse(readFileSync(planPath, 'utf8'))
const built = buildDocument(upgradePlan(fx.plan ?? fx))
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw)), path.basename(epw), 'local')
const ID = 'heating_y_ashp'

function run(doc: any) {
  const keep: { systems?: SystemsResults } = {}
  const r = simulate(doc, { weather, hourly: true, keep } as any)
  if (!r.ok) throw new Error(JSON.stringify(r.missing))
  const e = r.summary.energy
  if (!e.ok) throw new Error(JSON.stringify(e.missing))
  const g = e.systems.find((x) => x.id === ID)!
  return { summary: r.summary, g, e }
}
const months = (w: ArrayLike<number>) => { const m = new Array(12).fill(0); for (let h = 0; h < w.length; h++) m[weather.weather.hours.month[h] - 1] += w[h] / 1000; return m.map((x) => Math.round(x)) }
const base = structuredClone(built.doc)
const heatElec = (e: any) => e.hourly.filter((l: any) => l.end_use === 'heating' && l.fuel === 'electricity').reduce((s: Float64Array, l: any) => s.map((x, h) => x + l.w[h]), new Float64Array(8760))
const a = run(base)
const ha = heatElec(a.e)
const out: any = {
  source: 'scripts/130_example.mts', weather: { file: weather.file_name, sha256: weather.sha256 }, heat_pump: { id: ID, design_flow_c: base.system_groups.find((x: any) => x.id === ID).design_flow_c },
  note: 'heating electricity is the heating/electricity end-use line: the heat pump plus the building\'s other electric heating (VRF, panel heaters), which do not change',
  today: { served_kwh: Math.round(a.g.served_kwh), electricity_kwh: Math.round(a.g.fuel_kwh), scop: a.g.efficiency, eui: +a.e.eui_kwh_per_m2.toFixed(1), heating_electricity_by_month_kwh: months(ha), peak_heating_electricity_w: Math.round(Math.max(...ha)) },
  curves: [] as unknown[],
}
for (const capKw of caps) {
  const curve = structuredClone(built.doc)
  const sg = curve.system_groups.find((x: any) => x.id === ID)
  sg.source = 'ambient_air'
  sg.capacity_kw = Number(capKw)
  sg.performance = { kind: 'heat_pump', points: null, library: 'ruhnau2019_ashp', flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: 0.3, cd: null }
  const b = run(curve)
  const c = b.e.curves.find((x) => x.id === ID)!
  const hb = heatElec(b.e)
  out.curves.push({ capacity_kw: Number(capKw), served_kwh: Math.round(b.g.served_kwh), electricity_kwh: Math.round(b.g.fuel_kwh), seasonal_cop: c.seasonal == null ? null : +c.seasonal.toFixed(3), hours_short: c.hours_short, hours_running: c.hours_running, hours_cycling: c.hours_cycling, hours_outside_table: c.hours_outside_table, cop_range: [c.cop_min, c.cop_max], eui: +b.e.eui_kwh_per_m2.toFixed(1), heating_electricity_by_month_kwh: months(hb), peak_heating_electricity_w: Math.round(Math.max(...hb)), method: c.method })
}
writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n')
console.log(JSON.stringify(out, null, 1))
