/**
 * Brief 134: the community centre (docs/examples/community_centre.plan.json) with its office-wing MVHR's fans five ways,
 * through the run seam. Weather: any EPW (not committed). Plan-level edits only, as a user would make them.
 *
 *   as_drawn       the plan as committed (SFP from the template, on its schedule)
 *   demand         the MVHR on demand (people present, least share 0.3, inside its schedule), power in proportion to flow
 *   demand_vav     the same, fans stated as supply and extract 300 Pa at 0.6 each (SFP 1.0) with the fan laws, static pressure held at 25 %
 *   demand_ashrae  the same with ASHRAE 90.1 Appendix G's curve
 *   co2            demand on CO₂ (1000 / 400 ppm, 0.0052 l/s a person), the fan laws as demand_vav
 *
 * Run from frontend/:  npx vite-node ../scripts/134_example.mts <weather.epw> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { simulate } from '../frontend/src/sim2/run/seam'

const root = path.resolve(__dirname, '..')
const fx = JSON.parse(readFileSync(path.join(root, 'docs/examples/community_centre.plan.json'), 'utf8'))
const [epw, outPath] = process.argv.slice(2)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw)), path.basename(epw), 'local')

// An MVHR states both its fans (review M3): supply and extract 300 Pa at 0.6 each, SFP 1.0 W per l/s in all.
const VAV = { pressure_pa: 300, total_efficiency: 0.6, extract_pressure_pa: 300, extract_total_efficiency: 0.6, part_load: 'affinity', static_fraction: 0.25 }
const cases: Record<string, object | null> = {
  as_drawn: null,
  demand: { runs: 'demand', demand_min: 0.3 },
  demand_vav: { runs: 'demand', demand_min: 0.3, fan: VAV },
  demand_ashrae: { runs: 'demand', demand_min: 0.3, fan: { ...VAV, part_load: 'ashrae_90_1', static_fraction: null } },
  co2: { runs: 'demand', demand_min: 0.3, fan: VAV, demand_co2: { setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 } },
}
const out: Record<string, unknown> = { weather: path.basename(epw) }
for (const [name, edit] of Object.entries(cases)) {
  const p: any = upgradePlan(structuredClone(fx.plan))
  if (edit) Object.assign(p.systems.find((x: any) => x.id === 'y_mvhr'), edit)
  const built = buildDocument(p)
  if (!built.ok) throw new Error(JSON.stringify(built.issues))
  const r = simulate(built.doc as any, { weather })
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.missing)}`)
  const e = r.summary.energy
  if (!e?.ok) throw new Error(`${name}: ${JSON.stringify(e)}`)
  const fans = e.fans.filter((f) => f.id.startsWith('y_mvhr'))
  const row = {
    heating_kwh: Math.round(r.summary.building.heating_kwh),
    fans_all_kwh: Math.round(e.end_uses.filter((l) => l.end_use === 'fans').reduce((a, l) => a + l.kwh, 0)),
    mvhr_fans_kwh: Math.round(fans.reduce((a, f) => a + f.kwh, 0)),
    mvhr_hours: Math.round(fans[0]?.hours_run ?? 0), mvhr_mean_flow: +(fans[0]?.mean_flow_share ?? 0).toFixed(3),
    eui: +e.eui_kwh_per_m2.toFixed(1), method: fans[0]?.method,
  }
  out[name] = row
  console.log(name, JSON.stringify({ ...row, method: undefined }))
}
writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n')
