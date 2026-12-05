/**
 * Brief 133: the ground on the worked examples (school, community centre): heating with today's ground and with ISO
 * 13370 (clay or silt, perimeter from the drawing), NZA Sim's run and EnergyPlus (translator), on one weather file.
 * Run from frontend/:  npx vite-node ../scripts/133_example_ground.mts <weather.epw> <out.json> [<runs dir>] [--no-ep]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { simulate } from '../frontend/src/sim2/run/seam'
import { energyPlusInput, energyPlusSummary } from '../frontend/src/sim2/run/energyplus'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const root = path.resolve(__dirname, '..')
const [epwPath, outPath, runsArg, flag] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-133-ex')
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epwPath)), path.basename(epwPath), 'local')
const out: any[] = []
for (const ex of ['extended_school', 'community_centre']) {
  const plan = upgradePlan(JSON.parse(readFileSync(path.join(root, `docs/examples/${ex}.plan.json`), 'utf8')).plan)
  for (const soil of [null, 'clay_silt'] as const) {
    const p = structuredClone(plan); p.building = { ...(p.building ?? { q50: null, tb_multiplier: null, exposure: null }), ground_soil: soil }
    const built = buildDocument(p)
    if (!built.ok) throw new Error(JSON.stringify(built.issues))
    const t0 = Date.now()
    const r = simulate(built.doc, { weather })
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    const ground = (r.results as any).ground
    const floorLoss = r.results.zones.reduce((t, z) => t + z.breakdown.filter((l) => l.term === 'conduction' && built.doc.surfaces.find((s: any) => s.id === l.surface_id)?.kind === 'ground').reduce((a, l) => a - l.kwh, 0), 0)
    const row: any = { example: ex, ground: soil ? ground.label : "annual_mean_outdoor (today's)", run_s: (Date.now() - t0) / 1000, heating_kwh: Math.round(r.summary.building.heating_kwh), cooling_kwh: Math.round(r.summary.building.cooling_kwh), floor_loss_kwh: Math.round(floorLoss),
      ...(ground ? { b_prime_m: +ground.b_prime_m.toFixed(2), exposed_perimeter_m: +ground.exposed_perimeter_m.toFixed(1), area_m2: Math.round(ground.area_m2), floors: ground.floors.map((f: any) => ({ id: f.surface_id, u_layers: +f.u_layers_w_per_m2k.toFixed(3), u_iso: +f.u_iso_w_per_m2k.toFixed(3) })).slice(0, 6) } : {}) }
    if (flag !== '--no-ep') {
      const prep = energyPlusInput(built.doc, r.results, { weather })
      if (!prep.ok) throw new Error(JSON.stringify(prep.missing))
      const o = await runEnergyPlus({ ...prep.input, epw: readFileSync(epwPath, 'utf8') }, path.join(runs, `${ex}_${soil ?? 'today'}`))
      const ep = energyPlusSummary(prep.doc, r.results, prep.input, o, weather, 'systems')
      row.ep_heating_kwh = Math.round(ep.building.heating_kwh); row.ep_cooling_kwh = Math.round(ep.building.cooling_kwh)
      row.heating_vs_ep_pct = +((r.summary.building.heating_kwh / ep.building.heating_kwh - 1) * 100).toFixed(1)
      row.ep_run_s = +ep.run_s.toFixed(1)
    }
    console.log(JSON.stringify(row))
    out.push(row)
  }
}
writeFileSync(outPath, JSON.stringify({ source: 'scripts/133_example_ground.mts', weather: { file: path.basename(epwPath), sha256: weather.sha256 }, rows: out }, null, 1))
